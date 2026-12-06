// Re-encrypt the secrets of Chromium profiles copied from macOS so the Linux Chromium of the container can read them
// (fork/deploy/RUNBOOK.md, "Copy the home from the mini"). migrate-home.sh sends this file to `node -` in a throwaway
// container of the DSH image (no network, the service's uid, the home volume mounted) after a verified copy; it changes
// only the destination volume.
//   node - --root <home> [--dry-run]
//
// Both sides are Chrome for Testing 153.0.8010.12 (Playwright chromium-1243) launched with Playwright's
// `--use-mock-keychain --password-store=basic`, and both write OSCrypt values as `v10` + AES-128-CBC (IV of 16 spaces,
// PKCS#7) over the plaintext; only the key differs (components/os_crypt/async/browser in that Chromium):
//   macOS, keychain_key_provider.mm: the mock keychain's password "mock_password" (crypto/apple/fake_keychain_v2.mm),
//     PBKDF2-HMAC-SHA1, salt "saltysalt", 1003 iterations, 16 bytes;
//   Linux, posix_key_provider.cc: the fixed key PBKDF2-HMAC-SHA1("peanuts", "saltysalt", 1 iteration, 16 bytes).
// A cookie's plaintext starts with SHA-256 of its host_key (net/extras/sqlite/sqlite_persistent_cookie_store.cc, cookie
// database version 24); Linux Chromium deletes a cookie whose value it cannot decrypt. The plaintext is carried over
// unchanged. Every `v10` value of every table in the profile's encrypted databases is converted, so cookies, saved
// passwords and their notes, password sync metadata, autofill payment data, Autofill AI values and account tokens move
// alike; a value that decrypts with neither key, or that both keys read and nothing tells apart, is left as it is and
// counted.
//
// Prints counts per database column and never a value. Exit 1 when a database cannot be read or written.
'use strict'
const { createCipheriv, createDecipheriv, createHash, pbkdf2Sync } = require('node:crypto')
const { existsSync, lstatSync, readdirSync } = require('node:fs')
const { join, relative } = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const TAG = Buffer.from('v10')
const IV = Buffer.alloc(16, 0x20)
const MAC_KEY = pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1')
const LINUX_KEY = pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1')
// The profile databases OSCrypt writes to, relative to a profile directory (Default, Profile 1, ...).
const DATABASES = ['Cookies', 'Network/Cookies', 'Login Data', 'Login Data For Account', 'Web Data', 'Account Web Data']
// Directories that hold neither profiles nor databases.
const SKIP = new Set(['node_modules', '.git'])

function log(message) {
  process.stdout.write(`chromium-secrets: ${message}\n`)
}

function decrypt(key, value) {
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, IV)
    return Buffer.concat([decipher.update(value.subarray(TAG.length)), decipher.final()])
  } catch (error) {
    // A wrong key fails the padding check; the caller tries the other key.
    void error
    return undefined
  }
}

function encrypt(key, plaintext) {
  const cipher = createCipheriv('aes-128-cbc', key, IV)
  return Buffer.concat([TAG, cipher.update(plaintext), cipher.final()])
}

/**
 * Which key encrypted a v10 value. A wrong key still passes the padding check about once in 256 values, so when both keys
 * pass, a cookie is told by the SHA-256 of its host at the front of the plaintext and any other value by being UTF-8 text.
 * @param {Buffer} value - the stored value.
 * @param {string | undefined} host - the cookie's host_key, for the cookies table.
 * @returns {'mac' | 'linux' | 'unreadable' | 'ambiguous'} the key, or why none is known.
 */
function keyOf(value, host) {
  if (value.length <= TAG.length || (value.length - TAG.length) % 16 !== 0) return 'unreadable'
  const fits = (plain) => {
    if (plain === undefined) return false
    if (host !== undefined) return plain.length >= 32 && plain.subarray(0, 32).equals(createHash('sha256').update(host).digest())
    return true
  }
  const mac = fits(decrypt(MAC_KEY, value))
  const linux = fits(decrypt(LINUX_KEY, value))
  if (mac !== linux) return mac ? 'mac' : 'linux'
  if (!mac) return 'unreadable'
  const text = (plain) => { try { new TextDecoder('utf-8', { fatal: true }).decode(plain); return true } catch { return false } }
  const macText = text(decrypt(MAC_KEY, value))
  const linuxText = text(decrypt(LINUX_KEY, value))
  if (macText !== linuxText) return macText ? 'mac' : 'linux'
  return 'ambiguous'
}

/** A Chromium user-data directory: a `Default` profile beside Chromium's own files. */
function isUserDataDir(dir) {
  if (!existsSync(join(dir, 'Default'))) return false
  return ['Local State', 'Default/Preferences', 'Default/Cookies', 'Default/Network/Cookies', 'SingletonLock']
    .some(name => { try { lstatSync(join(dir, name)); return true } catch { return false } })
}

/** Every Chromium user-data directory under `dir`, not descending into one. */
function userDataDirs(dir, found = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return found
    throw error
  }
  if (isUserDataDir(dir)) {
    found.push(dir)
    return found
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !SKIP.has(entry.name)) userDataDirs(join(dir, entry.name), found)
  }
  return found
}

function quote(name) {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Convert one database in a single transaction.
 * @returns {Array<{column: string, converted: number, linux: number, unreadable: number}>} counts per column with v10 values.
 */
function convertDatabase(path, dryRun) {
  const db = new DatabaseSync(path)
  const counts = []
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    // Chromium keeps an empty rollback journal beside its databases; SQLite's default mode would delete it on commit.
    if (existsSync(`${path}-journal`)) db.exec('PRAGMA journal_mode = TRUNCATE')
    db.exec('BEGIN IMMEDIATE')
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name)
    for (const table of tables) {
      const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => row.name)
      for (const column of columns) {
        let rows
        try {
          rows = db.prepare(`SELECT rowid AS id, typeof(${quote(column)}) AS kind, CAST(${quote(column)} AS BLOB) AS value${table === 'cookies' && column === 'encrypted_value' ? ', host_key' : ''} FROM ${quote(table)} WHERE typeof(${quote(column)}) IN ('blob', 'text') AND substr(CAST(${quote(column)} AS BLOB), 1, 3) = X'763130'`).all()
        } catch (error) {
          // A WITHOUT ROWID table has no rowid to update by; Chromium keeps no OSCrypt value in one.
          log(`skipped ${relative(process.cwd(), path)} ${table}: ${error.message}`)
          break
        }
        if (rows.length === 0) continue
        const count = { column: `${table}.${column}`, converted: 0, linux: 0, unreadable: 0, ambiguous: 0 }
        const update = db.prepare(`UPDATE ${quote(table)} SET ${quote(column)} = CASE WHEN ? = 'text' THEN CAST(? AS TEXT) ELSE ? END WHERE rowid = ?`)
        for (const row of rows) {
          const value = Buffer.from(row.value)
          const origin = keyOf(value, row.host_key)
          if (origin === 'mac') {
            const next = encrypt(LINUX_KEY, decrypt(MAC_KEY, value))
            if (!dryRun) update.run(row.kind, next, next, row.id)
            count.converted += 1
          } else {
            count[origin] += 1
          }
        }
        counts.push(count)
      }
    }
    db.exec(dryRun ? 'ROLLBACK' : 'COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  } finally {
    db.close()
  }
  return counts
}

function main(argv) {
  const rootIndex = argv.indexOf('--root')
  const root = rootIndex >= 0 ? argv[rootIndex + 1] : undefined
  const dryRun = argv.includes('--dry-run')
  if (!root) {
    process.stderr.write('usage: node chromium-secrets.cjs --root <home> [--dry-run]\n')
    return 2
  }
  process.chdir(root)
  const profiles = userDataDirs(join(root, '.dsh'))
  if (profiles.length === 0) log(`no Chromium profile under ${join(root, '.dsh')}`)
  let failed = 0
  const total = { converted: 0, linux: 0, unreadable: 0, ambiguous: 0 }
  for (const userData of profiles) {
    const profileDirs = readdirSync(userData, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(userData, entry.name))
    for (const profile of profileDirs) {
      for (const name of DATABASES) {
        const path = join(profile, name)
        if (!existsSync(path)) continue
        try {
          const counts = convertDatabase(path, dryRun)
          for (const count of counts) {
            for (const key of Object.keys(total)) total[key] += count[key]
            log(`${relative(root, path)} ${count.column}: ${count.converted} re-encrypted for Linux, ${count.linux} already Linux, ${count.unreadable} readable by neither key, ${count.ambiguous} readable by both (both left as they are)`)
          }
          if (counts.length === 0) log(`${relative(root, path)}: no v10 values`)
        } catch (error) {
          failed += 1
          log(`FAILED ${relative(root, path)}: ${error.message}`)
        }
      }
    }
  }
  log(`${dryRun ? 'dry run: ' : ''}${profiles.length} profile(s), ${total.converted} value(s) re-encrypted, ${total.linux} already Linux, ${total.unreadable} unreadable, ${total.ambiguous} ambiguous${failed > 0 ? `, ${failed} database(s) FAILED` : ''}`)
  return failed > 0 ? 1 : 0
}

process.exitCode = main(process.argv.slice(2))
