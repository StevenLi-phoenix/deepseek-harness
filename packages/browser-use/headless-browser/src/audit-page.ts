/**
 * The audits page: the audits the browser kept, newest first, and a replay of
 * the one picked, segment by segment, beside the actions it noted, as Claude in
 * Chrome's Audits view shows them. Each audit links the automatic GIFs of its
 * Session from its time; a GIF no audit matches is listed on its own. Like the take-over page it is plain HTML
 * with an inline script, served by the Host. Every text from an audit (an
 * address, an action label) is set as text, never parsed as markup.
 *
 * @module @deepseek-ai/dsh-headless-browser/audit-page
 */

/** The served document; it contains no placeholders, so every byte is static. */
export const AUDIT_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>浏览器审计回放</title>
<link rel="stylesheet" href="/headless-browser/audits/player.css">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; display: flex; height: 100vh; background: #111318; color: #e7e9ee;
    font: 13px/1.5 -apple-system, "PingFang SC", "Segoe UI", sans-serif; }
  nav { width: 320px; flex: none; overflow: auto; background: #191c24; border-right: 1px solid #2a2f3a; }
  nav header { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid #2a2f3a; }
  nav header strong { flex: 1; }
  nav ul { list-style: none; margin: 0; padding: 0; }
  nav li { padding: 8px 14px; border-bottom: 1px solid #222631; cursor: pointer; }
  nav li:hover, nav li.on { background: #222838; }
  nav .meta { color: #98a0b3; font-size: 12px; }
  main { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: auto; padding: 14px; gap: 10px; }
  #title { font-weight: 600; }
  #segments { display: flex; flex-wrap: wrap; gap: 6px; }
  button { font: inherit; color: #10131a; background: #d7dded; border: 0; border-radius: 6px; padding: 3px 10px; cursor: pointer; }
  button.on { background: #9cc0ff; }
  button:hover { background: #eef1f8; }
  #player { min-height: 120px; }
  #actions { margin: 0; padding-left: 22px; }
  #actions li { cursor: pointer; color: #c9cede; }
  #actions li:hover { color: #fff; }
  .empty { color: #6f7686; }
  #gifs { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  #gifs a { color: #9cc0ff; }
</style>
</head>
<body>
<nav>
  <header><strong>审计回放</strong><button id="refresh">刷新</button></header>
  <ul id="list"></ul>
</nav>
<main>
  <div id="title" class="empty">选择左侧的一段审计</div>
  <div id="segments"></div>
  <div id="gifs"></div>
  <div id="player"></div>
  <ol id="actions"></ol>
  <div><button id="delete" hidden>删除这段审计</button></div>
</main>
<script src="/headless-browser/audits/player.js"></script>
<script>
(function () {
  'use strict'
  var BASE = '/headless-browser/audits'
  var list = document.getElementById('list')
  var title = document.getElementById('title')
  var segmentsBox = document.getElementById('segments')
  var playerBox = document.getElementById('player')
  var actionsBox = document.getElementById('actions')
  var deleteButton = document.getElementById('delete')
  var gifsBox = document.getElementById('gifs')
  // An audit ends after half an hour without an action; a GIF of its Session from then belongs to it.
  var IDLE_MS = 30 * 60 * 1000
  var current = null
  var player = null

  function when(t) { return new Date(t).toLocaleString() }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild) }
  function note(node, text) { clear(node); var p = document.createElement('p'); p.className = 'empty'; p.textContent = text; node.appendChild(p) }

  function json(path) { return fetch(BASE + path).then(function (response) { return response.json() }) }
  function matches(audit, gif) {
    return gif.owner === audit.owner && gif.startedAt <= audit.lastActivityAt + IDLE_MS && gif.endedAt >= audit.startedAt
  }
  function showGifs(gifs) {
    clear(gifsBox)
    if (gifs.length === 0) return
    var label = document.createElement('span')
    label.textContent = '自动 GIF：'
    gifsBox.appendChild(label)
    gifs.forEach(function (gif) {
      var link = document.createElement('a')
      link.href = BASE + '/gif?id=' + encodeURIComponent(gif.id)
      link.target = '_blank'
      link.rel = 'noopener'
      link.textContent = when(gif.startedAt) + '（' + gif.frames + ' 帧，' + Math.round(gif.bytes / 1024) + ' KB）'
      gifsBox.appendChild(link)
    })
  }

  function refresh() {
    Promise.all([json('/list'), json('/gifs')]).then(function (loaded) {
      var audits = Array.isArray(loaded[0]) ? loaded[0] : []
      var gifs = Array.isArray(loaded[1]) ? loaded[1] : []
      clear(list)
      if (audits.length === 0 && gifs.length === 0) { note(list, '还没有审计。用 headless_browser_set_config 把 audit_mode 设为 audit 后开始记录。'); return }
      var matched = []
      audits.forEach(function (audit) {
        var own = gifs.filter(function (gif) { return matches(audit, gif) })
        matched = matched.concat(own)
        var item = document.createElement('li')
        var head = document.createElement('div')
        head.textContent = when(audit.startedAt)
        var meta = document.createElement('div')
        meta.className = 'meta'
        meta.textContent = audit.actions + ' 个动作 · ' + audit.journey.join(' → ') + ' · ' + audit.owner + (own.length > 0 ? ' · ' + own.length + ' 个 GIF' : '')
        item.appendChild(head)
        item.appendChild(meta)
        item.onclick = function () { open(audit.id, item, own) }
        list.appendChild(item)
      })
      gifs.filter(function (gif) { return matched.indexOf(gif) < 0 }).forEach(function (gif) {
        var item = document.createElement('li')
        var head = document.createElement('div')
        head.textContent = 'GIF · ' + when(gif.startedAt)
        var meta = document.createElement('div')
        meta.className = 'meta'
        meta.textContent = gif.frames + ' 帧 · ' + gif.owner
        item.appendChild(head)
        item.appendChild(meta)
        item.onclick = function () {
          Array.prototype.forEach.call(list.children, function (node) { node.classList.toggle('on', node === item) })
          current = null
          deleteButton.hidden = true
          title.className = ''
          title.textContent = when(gif.startedAt) + ' · ' + gif.owner
          clear(segmentsBox); clear(actionsBox); clear(playerBox)
          showGifs([gif])
          var image = document.createElement('img')
          image.src = BASE + '/gif?id=' + encodeURIComponent(gif.id)
          image.style.maxWidth = '100%'
          playerBox.appendChild(image)
        }
        list.appendChild(item)
      })
    }).catch(function (error) { note(list, '读取审计失败：' + error) })
  }

  function open(id, item, gifs) {
    Array.prototype.forEach.call(list.children, function (node) { node.classList.toggle('on', node === item) })
    fetch(BASE + '/session?id=' + encodeURIComponent(id)).then(function (response) { return response.json() }).then(function (payload) {
      current = payload
      title.className = ''
      title.textContent = when(payload.session.startedAt) + ' · ' + payload.session.owner
      deleteButton.hidden = false
      showGifs(gifs)
      clear(segmentsBox)
      payload.segments.forEach(function (segment, index) {
        var button = document.createElement('button')
        button.textContent = (index + 1) + '. ' + (segment.url || segment.tab)
        button.onclick = function () { play(index) }
        segmentsBox.appendChild(button)
      })
      if (payload.segments.length === 0) { note(playerBox, '这段审计没有可回放的页面。'); clear(actionsBox) } else play(0)
    }).catch(function (error) { note(playerBox, '读取审计失败：' + error) })
  }

  function play(index) {
    var segment = current.segments[index]
    var stream = current.streams[segment.stream]
    Array.prototype.forEach.call(segmentsBox.children, function (node, at) { node.classList.toggle('on', at === index) })
    clear(playerBox)
    clear(actionsBox)
    player = null
    var start = stream && stream.events.length > 0 ? stream.events[0].timestamp : segment.tStart
    segment.actions.forEach(function (action) {
      var item = document.createElement('li')
      item.textContent = '+' + Math.max(0, Math.round((action.t - start) / 1000)) + 's ' + action.label
      item.onclick = function () { if (player) player.goto(Math.max(0, action.t - start), true) }
      actionsBox.appendChild(item)
    })
    if (!stream || stream.events.length < 2) { note(playerBox, '这一段的事件太少，无法回放。'); return }
    var Player = window.rrwebPlayer && window.rrwebPlayer.default ? window.rrwebPlayer.default : window.rrwebPlayer
    if (typeof Player !== 'function') { note(playerBox, '回放组件没有加载。'); return }
    player = new Player({ target: playerBox, props: { events: stream.events, width: Math.min(playerBox.clientWidth || 960, 1100), height: 560, autoPlay: false } })
    player.goto(Math.max(0, segment.tStart - start - 1000), false)
  }

  deleteButton.onclick = function () {
    if (!current) return
    deleteButton.disabled = true
    fetch(BASE + '/delete?id=' + encodeURIComponent(current.session.id), { method: 'POST' }).then(function () {
      current = null
      deleteButton.hidden = true
      title.className = 'empty'
      title.textContent = '选择左侧的一段审计'
      clear(segmentsBox); clear(playerBox); clear(actionsBox); clear(gifsBox)
      refresh()
    }).finally(function () { deleteButton.disabled = false })
  }
  document.getElementById('refresh').onclick = refresh
  refresh()
})()
</script>
</body>
</html>
`
