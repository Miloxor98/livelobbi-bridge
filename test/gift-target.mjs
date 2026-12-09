// A gift given to the opponent in a battle must not count as ours. Pure checks on the decision; no network.
import { tally } from './tally.mjs'
import { isOpponentGift, receiverId } from '../giftTarget.mjs'
const T = tally('gift-target'), ok = T.ok
const anchors = { 222: { name: 'Rival' }, 111: { name: 'Me' } }
ok(isOpponentGift({ toUser: { userId: '222' } }, '111', anchors) === true, 'a gift whose receiver is the other battle host is the opponent\'s')
ok(isOpponentGift({ toUser: { userId: '111' } }, '111', anchors) === false, 'a gift to me is mine')
ok(isOpponentGift({ user: { userId: '5' } }, '111', anchors) === false, 'no receiver on the gift: stays mine')
ok(isOpponentGift({ toUser: { userId: '222' } }, '', anchors) === false, 'my own id unknown: stays mine (cannot tell)')
ok(isOpponentGift({ toUser: { userId: '999' } }, '111', anchors) === false, 'receiver is not a host seen in this battle: stays mine')
ok(isOpponentGift({ toUser: { userId: '222' } }, '111', {}) === false, 'no battle hosts known yet: stays mine')
ok(isOpponentGift({ toUserId: '222' }, '111', anchors) === true && isOpponentGift({ giftExtra: { toUserId: '222' } }, '111', anchors) === true, 'the receiver is read from the other places TikTok has put it')
ok(receiverId({ toUser: { userId: '0' } }) === '', 'a zero receiver means none')
ok(isOpponentGift({ toUser: { userId: 222 } }, 111, anchors) === true, 'ids given as numbers still match')
T.done(); process.exit(T.fail ? 1 : 0)
