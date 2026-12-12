import type { TarotReading } from './deck.js';

/**
 * 22 张大阿卡纳的英文版：名字、正逆位问题、宜/忌。
 *
 * 单独一份、按 id 对齐中文牌库（deck.ts），理由：
 * - 中文文案是产品主语言，动它就是动主链路；英文只是同一张牌的另一套说法。
 * - 词槽 key 沿用中文（`{时长}` 这类占位符不会显示），values 顺序与中文一一对应，
 *   渲染时就能按中文已抽中的词槽值对齐到同一个英文值。
 * - 语气与中文一致：落在今天、人人都有、宜忌是小动作。
 */
export interface TarotCardEn {
  name: string;
  upright: TarotReading;
  reversed: TarotReading;
}

function reading(
  question: string,
  slots: Array<[string, string[]]>,
  good: string,
  bad: string,
): TarotReading {
  return {
    question,
    slots: slots.map(([key, values]) => ({ key, values })),
    good,
    bad,
  };
}

export const TAROT_EN: Record<number, TarotCardEn> = {
  0: {
    name: 'The Fool',
    upright: reading(
      'Is there a {时长} job you skipped today because of {借口}?',
      [
        ['时长', ['ten-minute', 'half-hour', 'whole-afternoon']],
        ['借口', ['not being ready', 'waiting for free time', 'waiting for the right mood']],
      ],
      'Start for ten minutes',
      'Wait until ready',
    ),
    reversed: reading(
      'Is there {一件事} you’ve prepared for {时长} but don’t really want to start?',
      [
        ['一件事', ['a plan', 'a course', 'an idea']],
        ['时长', ['a long time', 'half a year', 'a year']],
      ],
      'Admit you don’t want it',
      'Prepare some more',
    ),
  },
  1: {
    name: 'The Magician',
    upright: reading(
      'Do you have {东西} on your {设备} that you bought but never used?',
      [
        ['设备', ['phone', 'laptop']],
        ['东西', ['a membership', 'an app', 'a course']],
      ],
      'Use it once or cancel',
      'Leave it there',
    ),
    reversed: reading(
      'Is there {一件事} you know how to do but claim you can’t?',
      [['一件事', ['a task', 'a request', 'a chance']]],
      'Try once',
      'Turn it down',
    ),
  },
  2: {
    name: 'The High Priestess',
    upright: reading(
      'Was there {场景} today you wanted to refuse but said yes to?',
      [['场景', ['a request', 'a plan', 'an invitation']]],
      'Say no once',
      'Keep it in',
    ),
    reversed: reading(
      'Did you do {一件事} today that felt wrong but did it anyway?',
      [['一件事', ['a decision', 'a promise', 'a small thing']]],
      'Stop and ask yourself',
      'Ignore the feeling',
    ),
  },
  3: {
    name: 'The Empress',
    upright: reading(
      'Did someone reach out and you replied “{借口}” though you weren’t that busy?',
      [['借口', ['busy', 'later', 'some other day']]],
      'Answer properly once',
      'Use busy as an excuse',
    ),
    reversed: reading(
      'Did you drop {一件事} of your own for someone today?',
      [['一件事', ['a request', 'a task', 'an invitation']]],
      'Do yours first',
      'Say yes to everything',
    ),
  },
  4: {
    name: 'The Emperor',
    upright: reading(
      'Did you give an app or site your {信息} without knowing why?',
      [['信息', ['phone number', 'contacts', 'location', 'photos']]],
      'Check permissions once',
      'Tap agree',
    ),
    reversed: reading(
      'Did you follow {一件规矩} today that didn’t feel right?',
      [['一件规矩', ['a process', 'a rule', 'a default setting']]],
      'Ask why once',
      'Just follow it',
    ),
  },
  5: {
    name: 'The Hierophant',
    upright: reading(
      'Did {对象} talk to you today while you only half listened?',
      [['对象', ['family', 'a friend', 'a coworker']]],
      'Listen once, fully',
      'Scroll while listening',
    ),
    reversed: reading(
      'Is there a question you’d rather search for half an hour than ask {对象}?',
      [['对象', ['a coworker', 'a friend', 'family']]],
      'Ask it',
      'Keep searching',
    ),
  },
  6: {
    name: 'The Lovers',
    upright: reading(
      'Did you show {对象} only your good side today?',
      [['对象', ['a friend', 'a coworker', 'family']]],
      'Say one true thing',
      'Keep performing',
    ),
    reversed: reading(
      'Is there a choice — {选择} — where you said “whatever” but already had an answer?',
      [['选择', ['what to eat', 'where to go', 'what to do']]],
      'Say your answer',
      'Say whatever',
    ),
  },
  7: {
    name: 'The Chariot',
    upright: reading(
      'Is there {一件事} you’ve thought about for ages but haven’t started?',
      [['一件事', ['a call', 'an email', 'a decision', 'a small thing']]],
      'Do five minutes',
      'Think more',
    ),
    reversed: reading(
      'Did {一件事} get worse today the more you rushed it?',
      [['一件事', ['a task', 'a reply', 'a decision']]],
      'Pause five minutes',
      'Push harder',
    ),
  },
  8: {
    name: 'Strength',
    upright: reading(
      'Was there {话} you wanted to say but swallowed?',
      [['话', ['a comeback', 'a complaint', 'something hurtful']]],
      'Write it down',
      'Send it',
    ),
    reversed: reading(
      'Is there {一件事} you can’t carry anymore but keep carrying?',
      [['一件事', ['a task', 'a relationship', 'a feeling']]],
      'Say you’re tired',
      'Tough it out',
    ),
  },
  9: {
    name: 'The Hermit',
    upright: reading(
      'Did you have {时长} today that was completely yours?',
      [['时长', ['ten minutes', 'half an hour', 'an evening']]],
      'Keep ten minutes',
      'Fill every minute',
    ),
    reversed: reading(
      'Was there a moment you wanted to talk to {对象} but said nothing?',
      [['对象', ['a friend', 'family', 'a coworker']]],
      'Send one message',
      'Keep it in',
    ),
  },
  10: {
    name: 'Wheel of Fortune',
    upright: reading(
      'Was there {一件小事} today you took for granted?',
      [['一件小事', ['a run of green lights', 'perfect timing', 'a favor']]],
      'Note it down',
      'Skip it',
    ),
    reversed: reading(
      'Is there {一件变化} you now think “glad that happened”?',
      [['一件变化', ['a cancellation', 'a change', 'an accident']]],
      'Reframe it',
      'Only see the bad',
    ),
  },
  11: {
    name: 'Justice',
    upright: reading(
      'Is there {一个人} you hold to a different standard than others?',
      [['一个人', ['a friend', 'a coworker', 'a family member']]],
      'Apply one standard',
      'Keep double standards',
    ),
    reversed: reading(
      'Did {一件事} feel unfair today and you said nothing?',
      [['一件事', ['a plan', 'a comment', 'a decision']]],
      'Say one sentence',
      'Let it go',
    ),
  },
  12: {
    name: 'The Hanged Man',
    upright: reading(
      'Is there {一件事} where rushing won’t help and you can only wait?',
      [['一件事', ['a reply', 'a result', 'a decision']]],
      'Put it down',
      'Refresh again',
    ),
    reversed: reading(
      'Is there {一件事} that makes you angrier the more you think about it?',
      [['一件事', ['a comment', 'an attitude', 'a small thing']]],
      'Change angle',
      'Replay it',
    ),
  },
  13: {
    name: 'Death',
    upright: reading(
      'Do you keep {一件东西} only because it “might be useful”?',
      [['一件东西', ['a piece of clothing', 'a box', 'a file', 'a cable']]],
      'Toss one',
      'Keep it',
    ),
    reversed: reading(
      'Is there {一个对象} you’ve wanted to delete but haven’t?',
      [['一个对象', ['a group chat', 'a contact', 'an app']]],
      'Clear one',
      'Keep it',
    ),
  },
  14: {
    name: 'Temperance',
    upright: reading(
      'Was there {一笔小钱} today you forgot the moment you paid?',
      [['一笔小钱', ['a milk tea', 'a taxi', 'a takeout', 'a gadget']]],
      'Log one expense',
      'Let it slide',
    ),
    reversed: reading(
      'Did you overdo {一件事} today and ignore another completely?',
      [['一件事', ['work', 'phone scrolling', 'eating', 'sleep']]],
      'Adjust once',
      'Keep going',
    ),
  },
  15: {
    name: 'The Devil',
    upright: reading(
      'Is there {一件事} you knew was bad for you but did anyway?',
      [['一件事', ['a late night', 'a scroll', 'a big meal', 'a delay']]],
      'Admit it once',
      'Pretend it didn’t happen',
    ),
    reversed: reading(
      'Is there {App} trading your time for its ad revenue?',
      [['App', ['a short-video app', 'a social app', 'a game', 'a shopping app']]],
      'Mute it once',
      'Keep scrolling',
    ),
  },
  16: {
    name: 'The Tower',
    upright: reading(
      'When {一个计划} fell apart today, what was your first reaction?',
      [['一个计划', ['a schedule', 'a meeting', 'an outing']]],
      'Accept first',
      'Force it',
    ),
    reversed: reading(
      'Did {一个小信号} today point to a bigger problem?',
      [['一个小信号', ['a mistake', 'being late', 'a complaint']]],
      'Write it down',
      'Patch the surface',
    ),
  },
  17: {
    name: 'The Star',
    upright: reading(
      'Did someone {一个小忙} today without a thank-you?',
      [['一个小忙', ['bring you food', 'fetch your parcel', 'reply to you', 'check something for you']]],
      'Say thanks now',
      'Take it for granted',
    ),
    reversed: reading(
      'Did you do {一件事} for someone who doesn’t know?',
      [['一件事', ['a favor', 'a concession', 'a reminder']]],
      'Say it once',
      'Keep it in',
    ),
  },
  18: {
    name: 'The Moon',
    upright: reading(
      'Was there {消息} today you believed without checking the source?',
      [['消息', ['a piece of news', 'a screenshot', 'a forward']]],
      'Find the source',
      'Forward it on',
    ),
    reversed: reading(
      'Did you worry for ages about {结果} that hasn’t happened?',
      [['结果', ['an outcome', 'a reply', 'a decision']]],
      'Write it down',
      'Replay it',
    ),
  },
  19: {
    name: 'The Sun',
    upright: reading(
      'Is there {对象} you wanted to praise but didn’t?',
      [['对象', ['a friend', 'a coworker', 'family']]],
      'Praise them',
      'Let it go',
    ),
    reversed: reading(
      'Is there {对象} you only replied “mm”, “oh”, “ok” to?',
      [['对象', ['a friend', 'a coworker', 'family']]],
      'Say one more line',
      'Give a bare reply',
    ),
  },
  20: {
    name: 'Judgement',
    upright: reading(
      'Was there {一句话} you regretted the moment you said it?',
      [['一句话', ['a comeback', 'a joke', 'an angry line']]],
      'Add one line',
      'Act like nothing happened',
    ),
    reversed: reading(
      'Is there {对象} you keep waiting to speak first?',
      [['对象', ['a friend', 'family', 'a coworker']]],
      'Send first',
      'Keep waiting',
    ),
  },
  21: {
    name: 'The World',
    upright: reading(
      'Was there {一件小事} today you should praise yourself for?',
      [['一件小事', ['something long-delayed', 'a hard message', 'an early night']]],
      'Praise yourself',
      'Move to the next',
    ),
    reversed: reading(
      'Did you make things easier today at someone else’s expense — {一件小事}?',
      [['一件小事', ['cutting in line', 'blasting a speaker', 'taking a seat', 'leaving trash']]],
      'Do it differently',
      'Pretend you didn’t see',
    ),
  },
};
