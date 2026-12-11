/**
 * `wechat-guest` namespace dictionaries: the WeChat section's copy, with the lines that address the owner rewritten for
 * the family WeChat section, where a family member scans with their own WeChat and the owner only sets it up.
 */

import { de, en, es, fr, ja, pt, ru, zh, type WechatKey } from './locales.ts'

/** The keys the family WeChat section words differently. */
type GuestKey =
  | 'nav' | 'title' | 'status.failed' | 'bot.title' | 'bot.initial' | 'bot.owner' | 'unbound.hint' | 'row.inbound' | 'row.outbound'
  | 'window.hint' | 'window.closed.owner-silent' | 'window.closed.expired' | 'window.closed.used-up' | 'outbox.hint'
  | 'bind.hint' | 'bind.rebindHint' | 'qr.waiting' | 'qr.scanned' | 'qr.scanExpired' | 'qr.link' | 'expired.scanExpired' | 'code.hint' | 'code.retry'
  | 'done.hint' | 'unbind.hint'

/** Simplified Chinese. */
export const guestZh: Record<WechatKey, string> = {
  ...zh,
  ...{
    'nav': '家人微信',
    'title': '家人微信',
    'status.failed': '暂时读不到家人微信的状态，稍后自动重试。',
    'bot.title': '家人微信 bot',
    'bot.initial': '家',
    'bot.owner': '家人 {id}',
    'unbound.hint': '还没有绑定。让一位家人用自己的手机微信扫码后，他们就能在微信里和一个独立的助手聊天。这个助手只会聊天和上网查资料，碰不到你的任何数据。',
    'row.inbound': '家人的最后一条消息',
    'row.outbound': '助手的最后一条消息',
    'window.hint': '微信只让 bot 在家人发消息后的约 24 小时内回复约 10 条，发不出去的内容先排队。',
    'window.closed.owner-silent': '家人还没给它发过消息，窗口还没打开。',
    'window.closed.expired': '上一个窗口已过期，家人再发一条消息就会重新打开。',
    'window.closed.used-up': '这个窗口的回复额度用完了，家人再发一条消息就会重新打开。',
    'outbox.hint': '家人下次发消息时，它们会合成一条一起发出。',
    'bind.hint': '让家人用他们自己的手机微信扫码；不在身边的话，把二维码截图或下面的链接发给他们。每张码约 2 分钟失效，要发就发刚换的新码，让他们扫完马上点确认。bot 只和扫码的这个微信号对话。',
    'qr.scanExpired': '家人扫过码，但那张码在他们确认前就失效了，没有绑定成功，他们微信里的 ClawBot 对话现在不会回复。把这张新码发给他们，扫完马上点确认。',
    'expired.scanExpired': '家人扫过码，但码在他们确认前就失效了，没有绑定成功，他们微信里的 ClawBot 对话现在不会回复。换一个新二维码发给他们，扫完马上点确认。',
    'bind.rebindHint': '换一位家人，或登录失效时重新扫码。新账号会替换当前绑定。',
    'qr.waiting': '让家人用手机微信扫描这个二维码',
    'qr.scanned': '已扫码，请家人在手机微信上确认',
    'qr.link': '扫不了？把这个链接发给家人，让他们在微信里打开',
    'code.hint': '输入家人手机微信上显示的数字（可以打电话问一下）。',
    'code.retry': '数字不对，再问一下家人手机上显示的数字。',
    'done.hint': '家人现在就可以在微信里给它发消息了。',
    'unbind.hint': '解绑后 bot 不再收发家人的微信消息，要发的内容先排队。账号文件会改名留在原处，不会被删除。',
  } satisfies Record<GuestKey, string>,
}

/** English. */
export const guestEn: Record<WechatKey, string> = {
  ...en,
  ...{
    'nav': 'Family WeChat',
    'title': 'Family WeChat',
    'status.failed': 'The family WeChat status is unavailable right now; retrying automatically.',
    'bot.title': 'Family WeChat bot',
    'bot.initial': 'F',
    'bot.owner': 'Family member {id}',
    'unbound.hint': 'Not bound yet. Once a family member scans the code with their own WeChat, they can chat with a separate assistant there. It can only talk and look things up on the web; it cannot reach any of your data.',
    'row.inbound': 'Their last message',
    'row.outbound': 'The assistant\'s last message',
    'window.hint': 'WeChat lets the bot send about 10 replies within about 24 hours of their message; what cannot go out waits in a queue.',
    'window.closed.owner-silent': 'They have not written to it yet, so the window has not opened.',
    'window.closed.expired': 'The last window ended; it opens again with their next message.',
    'window.closed.used-up': 'This window\'s replies are used up; it opens again with their next message.',
    'outbox.hint': 'When they next write, these go out together as one digest.',
    'bind.hint': 'Have the family member scan the code with WeChat on their own phone; if they are not with you, send them a screenshot of the code or the link below. Each code lasts about 2 minutes, so send a fresh one and have them confirm right after scanning. The bot talks only to the WeChat account that scans it.',
    'qr.scanExpired': 'They scanned a code, but it expired before they confirmed, so nothing was bound and the ClawBot chat in their WeChat will not answer. Send them this new code and have them confirm right after scanning.',
    'expired.scanExpired': 'They scanned a code, but it expired before they confirmed, so nothing was bound and the ClawBot chat in their WeChat will not answer. Get a new code, send it to them, and have them confirm right after scanning.',
    'bind.rebindHint': 'Scan again for another family member or after the sign-in expired. The new account replaces the current binding.',
    'qr.waiting': 'Have them scan this code with WeChat on their phone',
    'qr.scanned': 'Scanned. They confirm on their phone',
    'qr.link': 'Cannot scan it? Send them this link to open in WeChat',
    'code.hint': 'Enter the number their phone shows (a phone call is the quickest way to ask).',
    'code.retry': 'That number did not match. Ask them for the number on their phone again.',
    'done.hint': 'They can message it on WeChat right away.',
    'unbind.hint': 'After unbinding, the bot stops sending and receiving their WeChat messages and what it wants to send waits in the queue. The account file is renamed in place, never deleted.',
  } satisfies Record<GuestKey, string>,
}

/** Japanese. */
export const guestJa: Record<WechatKey, string> = {
  ...ja,
  ...{
    'nav': '家族の WeChat',
    'title': '家族の WeChat',
    'status.failed': '今は家族の WeChat の状態を読み取れません。自動で再試行します。',
    'bot.title': '家族の WeChat bot',
    'bot.initial': '家',
    'bot.owner': '家族 {id}',
    'unbound.hint': 'まだ連携されていません。家族が自分の WeChat でコードを読み取ると、そこで専用のアシスタントと話せます。アシスタントは会話とウェブ検索しかできず、あなたのデータには触れられません。',
    'row.inbound': '家族の最後のメッセージ',
    'row.outbound': 'アシスタントの最後のメッセージ',
    'window.hint': 'WeChat では、家族のメッセージから約 24 時間以内に約 10 件まで返信できます。送れない分は順番待ちになります。',
    'window.closed.owner-silent': '家族がまだメッセージを送っていないため、ウィンドウは開いていません。',
    'window.closed.expired': '前のウィンドウは終了しました。家族が次にメッセージを送ると再び開きます。',
    'window.closed.used-up': 'このウィンドウの返信枠を使い切りました。家族が次にメッセージを送ると再び開きます。',
    'outbox.hint': '家族が次にメッセージを送ると、まとめて 1 件で届きます。',
    'bind.hint': '家族に自分のスマホの WeChat でコードを読み取ってもらいます。そばにいないときは、コードのスクリーンショットか下のリンクを送ってください。各コードは約 2 分で期限切れになるので、新しいコードを送り、読み取ったらすぐ確認してもらってください。ボットは読み取ったアカウントとだけ会話します。',
    'qr.scanExpired': '家族がコードを読み取りましたが、確認前に期限切れになり、連携できませんでした。家族の WeChat の ClawBot は今は返信しません。この新しいコードを送り、読み取ったらすぐ確認してもらってください。',
    'expired.scanExpired': '家族がコードを読み取りましたが、確認前に期限切れになり、連携できませんでした。家族の WeChat の ClawBot は今は返信しません。新しいコードを取得して送り、読み取ったらすぐ確認してもらってください。',
    'bind.rebindHint': '別の家族に替えるときや、ログインが失効したときに再度読み取ります。新しいアカウントが現在の連携を置き換えます。',
    'qr.waiting': '家族にスマホの WeChat でこのコードを読み取ってもらってください',
    'qr.scanned': '読み取り済み。家族のスマホで確認してもらってください',
    'qr.link': '読み取れない場合は、このリンクを家族に送り、WeChat で開いてもらってください',
    'code.hint': '家族のスマホに表示されている数字を入力してください（電話で聞くのが早いです）。',
    'code.retry': '数字が一致しません。もう一度家族に数字を確認してください。',
    'done.hint': '家族はすぐに WeChat でメッセージを送れます。',
    'unbind.hint': '連携を解除すると、ボットは家族の WeChat の送受信をやめ、送りたい内容は順番待ちになります。アカウントファイルは名前を変えて元の場所に残り、削除されません。',
  } satisfies Record<GuestKey, string>,
}

/** Spanish. */
export const guestEs: Record<WechatKey, string> = {
  ...es,
  ...{
    'nav': 'WeChat familiar',
    'title': 'WeChat familiar',
    'status.failed': 'El estado del WeChat familiar no está disponible ahora; se reintentará solo.',
    'bot.title': 'Bot del WeChat familiar',
    'bot.initial': 'F',
    'bot.owner': 'Familiar {id}',
    'unbound.hint': 'Aún no está vinculado. Cuando un familiar escanee el código con su propio WeChat, podrá hablar allí con un asistente aparte. Solo conversa y busca en la web; no llega a ninguno de tus datos.',
    'row.inbound': 'Su último mensaje',
    'row.outbound': 'Último mensaje del asistente',
    'window.hint': 'WeChat deja al bot enviar unas 10 respuestas en unas 24 horas tras su mensaje; lo que no sale espera en cola.',
    'window.closed.owner-silent': 'Aún no le ha escrito, así que la ventana no se ha abierto.',
    'window.closed.expired': 'La última ventana terminó; se abre de nuevo con su próximo mensaje.',
    'window.closed.used-up': 'Se agotaron las respuestas de esta ventana; se abre de nuevo con su próximo mensaje.',
    'outbox.hint': 'Cuando vuelva a escribir, saldrán juntas en un solo resumen.',
    'bind.hint': 'Pide al familiar que escanee el código con WeChat en su propio móvil; si no está contigo, envíale una captura del código o el enlace de abajo. Cada código dura unos 2 minutos: envía uno recién generado y pídele que confirme nada más escanearlo. El bot solo habla con la cuenta que lo escanea.',
    'qr.scanExpired': 'Escaneó un código, pero caducó antes de que confirmara, así que no se vinculó nada y el chat de ClawBot en su WeChat no responderá. Envíale este código nuevo y pídele que confirme nada más escanearlo.',
    'expired.scanExpired': 'Escaneó un código, pero caducó antes de que confirmara, así que no se vinculó nada y el chat de ClawBot en su WeChat no responderá. Obtén un código nuevo, envíaselo y pídele que confirme nada más escanearlo.',
    'bind.rebindHint': 'Escanea de nuevo para otro familiar o si la sesión caducó. La cuenta nueva reemplaza a la actual.',
    'qr.waiting': 'Pídele que escanee este código con WeChat en su móvil',
    'qr.scanned': 'Escaneado. Que lo confirme en su móvil',
    'qr.link': '¿No se puede escanear? Envíale este enlace para abrirlo en WeChat',
    'code.hint': 'Escribe el número que muestra su móvil (una llamada es lo más rápido).',
    'code.retry': 'Ese número no coincide. Pregúntale otra vez el número de su móvil.',
    'done.hint': 'Ya puede escribirle por WeChat.',
    'unbind.hint': 'Al desvincular, el bot deja de enviar y recibir sus mensajes de WeChat y lo que quiera enviar espera en cola. El archivo de cuenta se renombra en su sitio, nunca se borra.',
  } satisfies Record<GuestKey, string>,
}

/** French. */
export const guestFr: Record<WechatKey, string> = {
  ...fr,
  ...{
    'nav': 'WeChat familial',
    'title': 'WeChat familial',
    'status.failed': 'L\'état du WeChat familial est indisponible ; nouvel essai automatique.',
    'bot.title': 'Bot WeChat familial',
    'bot.initial': 'F',
    'bot.owner': 'Proche {id}',
    'unbound.hint': 'Pas encore lié. Dès qu\'un proche scanne le code avec son propre WeChat, il peut y parler à un assistant distinct. Celui-ci ne fait que discuter et chercher sur le web ; il n\'accède à aucune de vos données.',
    'row.inbound': 'Son dernier message',
    'row.outbound': 'Dernier message de l\'assistant',
    'window.hint': 'WeChat laisse le bot envoyer environ 10 réponses dans les 24 h qui suivent son message ; le reste attend en file.',
    'window.closed.owner-silent': 'Il ne lui a pas encore écrit : la fenêtre n\'est pas ouverte.',
    'window.closed.expired': 'La dernière fenêtre est terminée ; elle se rouvre à son prochain message.',
    'window.closed.used-up': 'Les réponses de cette fenêtre sont épuisées ; elle se rouvre à son prochain message.',
    'outbox.hint': 'À son prochain message, elles partent ensemble en un seul résumé.',
    'bind.hint': 'Demandez au proche de scanner le code avec WeChat sur son propre téléphone ; s\'il n\'est pas avec vous, envoyez-lui une capture du code ou le lien ci-dessous. Chaque code dure environ 2 minutes : envoyez-en un tout juste généré et demandez-lui de confirmer dès le scan. Le bot ne parle qu\'au compte qui le scanne.',
    'qr.scanExpired': 'Il a scanné un code, mais celui-ci a expiré avant sa confirmation : rien n\'a été lié et la conversation ClawBot de son WeChat ne répondra pas. Envoyez-lui ce nouveau code et demandez-lui de confirmer dès le scan.',
    'expired.scanExpired': 'Il a scanné un code, mais celui-ci a expiré avant sa confirmation : rien n\'a été lié et la conversation ClawBot de son WeChat ne répondra pas. Obtenez un nouveau code, envoyez-le-lui et demandez-lui de confirmer dès le scan.',
    'bind.rebindHint': 'Scannez à nouveau pour un autre proche ou après l\'expiration de la connexion. Le nouveau compte remplace le lien actuel.',
    'qr.waiting': 'Faites-lui scanner ce code avec WeChat sur son téléphone',
    'qr.scanned': 'Scanné. Il confirme sur son téléphone',
    'qr.link': 'Impossible à scanner ? Envoyez-lui ce lien à ouvrir dans WeChat',
    'code.hint': 'Saisissez le nombre affiché sur son téléphone (un appel est le plus rapide).',
    'code.retry': 'Ce nombre ne correspond pas. Redemandez-lui le nombre affiché.',
    'done.hint': 'Il peut lui écrire sur WeChat dès maintenant.',
    'unbind.hint': 'Après la déliaison, le bot n\'envoie ni ne reçoit plus ses messages WeChat, et ce qu\'il veut envoyer attend en file. Le fichier de compte est renommé sur place, jamais supprimé.',
  } satisfies Record<GuestKey, string>,
}

/** German. */
export const guestDe: Record<WechatKey, string> = {
  ...de,
  ...{
    'nav': 'Familien-WeChat',
    'title': 'Familien-WeChat',
    'status.failed': 'Der Status des Familien-WeChat ist gerade nicht verfügbar; es wird automatisch erneut versucht.',
    'bot.title': 'Familien-WeChat-Bot',
    'bot.initial': 'F',
    'bot.owner': 'Familienmitglied {id}',
    'unbound.hint': 'Noch nicht verbunden. Sobald ein Familienmitglied den Code mit dem eigenen WeChat scannt, kann es dort mit einem eigenen Assistenten sprechen. Der kann nur chatten und im Web suchen; an deine Daten kommt er nicht heran.',
    'row.inbound': 'Seine letzte Nachricht',
    'row.outbound': 'Letzte Nachricht des Assistenten',
    'window.hint': 'WeChat erlaubt dem Bot etwa 10 Antworten innerhalb von etwa 24 Stunden nach seiner Nachricht; was nicht rausgeht, wartet in der Warteschlange.',
    'window.closed.owner-silent': 'Es hat noch nicht geschrieben, daher ist das Fenster noch nicht offen.',
    'window.closed.expired': 'Das letzte Fenster ist abgelaufen; mit seiner nächsten Nachricht öffnet es sich wieder.',
    'window.closed.used-up': 'Die Antworten dieses Fensters sind aufgebraucht; mit seiner nächsten Nachricht öffnet es sich wieder.',
    'outbox.hint': 'Wenn es das nächste Mal schreibt, gehen sie zusammen als eine Übersicht raus.',
    'bind.hint': 'Lass das Familienmitglied den Code mit WeChat auf dem eigenen Handy scannen; ist es nicht bei dir, schick ihm einen Screenshot des Codes oder den Link unten. Jeder Code gilt etwa 2 Minuten: Schick einen frischen und lass es direkt nach dem Scannen bestätigen. Der Bot spricht nur mit dem Konto, das ihn scannt.',
    'qr.scanExpired': 'Es hat einen Code gescannt, der aber vor seiner Bestätigung abgelaufen ist: Es wurde nichts verbunden, und der ClawBot-Chat in seinem WeChat antwortet nicht. Schick ihm diesen neuen Code und lass es direkt nach dem Scannen bestätigen.',
    'expired.scanExpired': 'Es hat einen Code gescannt, der aber vor seiner Bestätigung abgelaufen ist: Es wurde nichts verbunden, und der ClawBot-Chat in seinem WeChat antwortet nicht. Hol einen neuen Code, schick ihn ihm und lass es direkt nach dem Scannen bestätigen.',
    'bind.rebindHint': 'Erneut scannen für ein anderes Familienmitglied oder nach Ablauf der Anmeldung. Das neue Konto ersetzt die aktuelle Verbindung.',
    'qr.waiting': 'Lass diesen Code mit WeChat auf seinem Handy scannen',
    'qr.scanned': 'Gescannt. Es bestätigt auf seinem Handy',
    'qr.link': 'Lässt sich nicht scannen? Schick ihm diesen Link zum Öffnen in WeChat',
    'code.hint': 'Gib die Zahl ein, die sein Handy zeigt (ein Anruf geht am schnellsten).',
    'code.retry': 'Die Zahl passt nicht. Frag noch einmal nach der Zahl auf seinem Handy.',
    'done.hint': 'Es kann ihm jetzt sofort auf WeChat schreiben.',
    'unbind.hint': 'Nach dem Trennen sendet und empfängt der Bot seine WeChat-Nachrichten nicht mehr, und was er senden will, wartet in der Warteschlange. Die Kontodatei wird an Ort und Stelle umbenannt, nie gelöscht.',
  } satisfies Record<GuestKey, string>,
}

/** Russian. */
export const guestRu: Record<WechatKey, string> = {
  ...ru,
  ...{
    'nav': 'Семейный WeChat',
    'title': 'Семейный WeChat',
    'status.failed': 'Состояние семейного WeChat сейчас недоступно; повтор будет автоматически.',
    'bot.title': 'Бот семейного WeChat',
    'bot.initial': 'С',
    'bot.owner': 'Родственник {id}',
    'unbound.hint': 'Пока не привязано. Когда родственник отсканирует код своим WeChat, он сможет общаться там с отдельным ассистентом. Тот умеет только разговаривать и искать в интернете и не имеет доступа к вашим данным.',
    'row.inbound': 'Его последнее сообщение',
    'row.outbound': 'Последнее сообщение ассистента',
    'window.hint': 'WeChat позволяет боту отправить около 10 ответов в течение примерно 24 часов после его сообщения; то, что не ушло, ждёт в очереди.',
    'window.closed.owner-silent': 'Он ещё не писал боту, поэтому окно не открыто.',
    'window.closed.expired': 'Прошлое окно закончилось; оно откроется снова с его следующим сообщением.',
    'window.closed.used-up': 'Ответы этого окна исчерпаны; оно откроется снова с его следующим сообщением.',
    'outbox.hint': 'Когда он напишет в следующий раз, они уйдут вместе одной сводкой.',
    'bind.hint': 'Попросите родственника отсканировать код в WeChat на своём телефоне; если его нет рядом, отправьте ему снимок кода или ссылку ниже. Каждый код действует около 2 минут: отправляйте только что полученный и просите подтвердить сразу после сканирования. Бот общается только с той учётной записью, которая его отсканировала.',
    'qr.scanExpired': 'Он отсканировал код, но тот истёк до подтверждения: привязка не состоялась, и чат ClawBot в его WeChat не ответит. Отправьте ему этот новый код и попросите подтвердить сразу после сканирования.',
    'expired.scanExpired': 'Он отсканировал код, но тот истёк до подтверждения: привязка не состоялась, и чат ClawBot в его WeChat не ответит. Получите новый код, отправьте ему и попросите подтвердить сразу после сканирования.',
    'bind.rebindHint': 'Отсканируйте снова для другого родственника или после истечения входа. Новая учётная запись заменит текущую привязку.',
    'qr.waiting': 'Попросите его отсканировать этот код в WeChat на телефоне',
    'qr.scanned': 'Отсканировано. Он подтверждает на своём телефоне',
    'qr.link': 'Не сканируется? Отправьте ему эту ссылку, чтобы открыть её в WeChat',
    'code.hint': 'Введите число, которое показывает его телефон (быстрее всего спросить по телефону).',
    'code.retry': 'Число не совпало. Уточните у него число на телефоне ещё раз.',
    'done.hint': 'Он может писать боту в WeChat прямо сейчас.',
    'unbind.hint': 'После отвязки бот перестаёт отправлять и получать его сообщения WeChat, а то, что нужно отправить, ждёт в очереди. Файл учётной записи переименовывается на месте и никогда не удаляется.',
  } satisfies Record<GuestKey, string>,
}

/** Portuguese. */
export const guestPt: Record<WechatKey, string> = {
  ...pt,
  ...{
    'nav': 'WeChat da família',
    'title': 'WeChat da família',
    'status.failed': 'O estado do WeChat da família não está disponível agora; nova tentativa automática.',
    'bot.title': 'Bot do WeChat da família',
    'bot.initial': 'F',
    'bot.owner': 'Familiar {id}',
    'unbound.hint': 'Ainda não vinculado. Quando um familiar escanear o código com o próprio WeChat, poderá conversar ali com um assistente separado. Ele só conversa e pesquisa na web; não alcança nenhum dos seus dados.',
    'row.inbound': 'A última mensagem dele',
    'row.outbound': 'Última mensagem do assistente',
    'window.hint': 'O WeChat deixa o bot enviar cerca de 10 respostas em cerca de 24 horas após a mensagem dele; o que não sai espera na fila.',
    'window.closed.owner-silent': 'Ele ainda não escreveu, então a janela não abriu.',
    'window.closed.expired': 'A última janela terminou; ela reabre com a próxima mensagem dele.',
    'window.closed.used-up': 'As respostas desta janela acabaram; ela reabre com a próxima mensagem dele.',
    'outbox.hint': 'Quando ele escrever de novo, elas saem juntas num só resumo.',
    'bind.hint': 'Peça ao familiar que escaneie o código com o WeChat do próprio celular; se ele não estiver com você, envie uma captura do código ou o link abaixo. Cada código dura cerca de 2 minutos: envie um recém-gerado e peça que ele confirme logo após escanear. O bot só conversa com a conta que o escaneia.',
    'qr.scanExpired': 'Ele escaneou um código, mas o código expirou antes da confirmação: nada foi vinculado e a conversa do ClawBot no WeChat dele não vai responder. Envie este código novo e peça que ele confirme logo após escanear.',
    'expired.scanExpired': 'Ele escaneou um código, mas o código expirou antes da confirmação: nada foi vinculado e a conversa do ClawBot no WeChat dele não vai responder. Obtenha um código novo, envie para ele e peça que confirme logo após escanear.',
    'bind.rebindHint': 'Escaneie de novo para outro familiar ou depois que o login expirar. A conta nova substitui o vínculo atual.',
    'qr.waiting': 'Peça que ele escaneie este código com o WeChat no celular',
    'qr.scanned': 'Escaneado. Ele confirma no celular',
    'qr.link': 'Não dá para escanear? Envie este link para ele abrir no WeChat',
    'code.hint': 'Digite o número que aparece no celular dele (uma ligação é o mais rápido).',
    'code.retry': 'Esse número não confere. Pergunte de novo o número no celular dele.',
    'done.hint': 'Ele já pode escrever pelo WeChat.',
    'unbind.hint': 'Ao desvincular, o bot para de enviar e receber as mensagens de WeChat dele, e o que quiser enviar espera na fila. O arquivo da conta é renomeado no lugar, nunca apagado.',
  } satisfies Record<GuestKey, string>,
}
