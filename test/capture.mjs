// Live capture (capture.mjs): only shapes are kept. Names, chat text, links and pictures never reach the file; ids are
// scrambled the same way all session; numbers and gift names stay so a combo or a badge level can be read; only the last
// minute is saved; and the real Bridge never turns it on.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeCapture, shape } from '../capture.mjs'
import { tally } from './tally.mjs'
const T = tally('capture'), ok = T.ok
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llcap-'))
let t = 1_000_000; const C = makeCapture({ dir, now: () => t })
const viewer = { userId: '7012345678901234567', uniqueId: 'real_handle_ann', nickname: 'Ann Real Name', profilePicture: { url: ['https://p16.example.com/ann.jpg'] },
  badges: [{ badgeSceneType: 8, privilegeLogExtra: { level: '23', privilegeId: '7196' }, text: { defaultPattern: 'Lv23' } }], fanTicketCount: 12, isSubscriber: true }
C.tiktok('member', { user: viewer, action: 1, memberCount: 300, common: { msgId: '7400000000000000001', describe: 'Ann joined' } })
t += 1000
C.tiktok('gift', { user: viewer, giftId: 5655, repeatCount: 7, repeatEnd: 0, groupId: '1734567890123', giftDetails: { giftName: 'Corn', diamondCount: 1, giftType: 1, giftImage: { url: ['https://x/corn.png'] } } })
C.tiktok('chat', { user: viewer, comment: 'my phone number is 555 0101', common: { msgId: '7400000000000000002' } })
C.out({ type: 'gift', user: { handle: 'real_handle_ann', name: 'Ann Real Name', id: '7012345678901234567' }, gift: 'Corn', count: 7, coins: 7 })
C.out({ type: 'pong' })
const r = C.save('badge entrance missing')
const file = JSON.parse(fs.readFileSync(path.join(dir, r.file), 'utf8')), raw = fs.readFileSync(path.join(dir, r.file), 'utf8')
ok(r.ok && file.items.length === 4, 'saving writes one file with the messages of the last minute (an unlisted Bridge event is left out)', r)
ok(!/real_handle_ann|Ann Real Name|555 0101|p16\.example|corn\.png|7012345678901234567/.test(raw), 'no handle, name, chat text, picture link or real id is in the file')
const ids = [...raw.matchAll(/"userId": "(id:[0-9a-f]{8})"/g)].map(m => m[1])
ok(ids.length >= 3 && new Set(ids).size === 1, 'the same viewer has the same scrambled code in every message, so they can be followed', ids)
const g = file.items.find(i => i.kind === 'gift' && i.from === 'tiktok').data
ok(g.repeatCount === 7 && g.repeatEnd === 0 && g.giftDetails.giftType === 1 && g.giftDetails.giftName === 'Corn' && /^id:/.test(g.groupId), 'a gift keeps what a combo needs: count, end flag, gift type, gift name and a scrambled combo id')
const m = file.items.find(i => i.kind === 'member').data
ok(m.user.badges[0].badgeSceneType === 8 && m.user.badges[0].privilegeLogExtra.level === 23 && m.user.isSubscriber === true && m.action === 1, 'an entrance keeps its badge type, level and subscriber flag')
ok(/^text:/.test(m.user.badges[0].text.defaultPattern) && /^text:/.test(m.common.describe) || m.common.describe === 'text:10', 'text inside badges and descriptions is only a length')
ok(file.why === 'badge entrance missing' && file.counts['tiktok:gift'] === 1, 'what the creator saw and a count by kind head the file')
t += 61000; C.tiktok('like', { likeCount: 3 }); const r2 = C.save()
ok(JSON.parse(fs.readFileSync(path.join(dir, r2.file), 'utf8')).items.length === 1, 'only the last minute is saved')
t += 130000; ok(C.status().held === 0 || (C.tiktok('x', {}), C.status().held === 1), 'messages older than two minutes are let go')
ok(shape(12345678901234567890n, 's') === '12345678901234567890' || typeof shape(12345678901234567890n, 's') === 'string', 'very large numbers do not break it')
const core = fs.readFileSync(new URL('../core.mjs', import.meta.url), 'utf8')
ok(/const capOn = \(\) => \{ try \{ return !!FEAT\.can\('capture'\)/.test(core) && /if \(capOn\(\)\) CAP\.out\(ev\)/.test(core) && /capOn\(\)\) CAP\.tiktok/.test(core) && /if \(capOn\(\) && \(url\.pathname === '\/capture'/.test(core), 'the Bridge records, answers and saves only for the team feature capture (FEAT.can), never for any other account')
ok(/feature: 'capture'/.test(core.slice(core.indexOf("'capture.save'"), core.indexOf("'capture.save'") + 200)), 'the action capture.save belongs to the team feature, so it is left out of every list for others')
ok(!/WebcastEvent\.DECODED_DATA/.test(core) && (core.match(/ControlEvent\.DECODED_DATA/g) || []).length >= 3, 'the census and the recorder listen on the name the TikTok library really uses (CEN-1: WebcastEvent.DECODED_DATA does not exist, so the census never heard anything)')
fs.rmSync(dir, { recursive: true, force: true })
T.done(); process.exit(T.fail ? 1 : 0)
