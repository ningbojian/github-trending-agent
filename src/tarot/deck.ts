/**
 * 22 张大阿卡纳：每张一个正位 / 逆位读法。
 *
 * 文案标准见 docs/research/tarot-copy-v1.md：
 * - 落在今天、人人都有、五秒能答、不评判、宜忌是小动作。
 * - `{key}` 是词槽，抽牌时按 key 从 values 里取一个值填进去；
 *   同一问题 + 不同词槽 = 不同问法，牌面重复感会低很多。
 *
 * lens 只用于抽牌分组（自己 / 别人 / 今天的世界），**不显示在卡片上**。
 */
export type TarotLens = 'self' | 'others' | 'world';
export interface TarotSlot {
  key: string;
  values: string[];
}
export interface TarotReading {
  /** 含 `{key}` 占位的主问题。 */
  question: string;
  slots: TarotSlot[];
  good: string;
  bad: string;
}
export interface TarotCard {
  /** 大阿卡纳编号 0–21，也是收藏格子的顺序。 */
  id: number;
  /** 罗马数字；0 号牌写作「0」。 */
  numeral: string;
  name: string;
  lens: TarotLens;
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
export const TAROT_CARDS: TarotCard[] = [
  {
    id: 0,
    numeral: '0',
    name: '愚者',
    lens: 'self',
    upright: reading(
      '今天有没有一件{时长}能做完的小事，你因为{借口}没做？',
      [
        ['时长', ['十分钟', '半小时', '一个下午']],
        ['借口', ['还没准备好', '等有空', '等状态好']],
      ],
      '先做十分钟',
      '等准备好',
    ),
    reversed: reading(
      '你有没有{一件事}，已经准备了{时长}，但其实你并不想开始？',
      [
        ['一件事', ['一个计划', '一个课程', '一个想法']],
        ['时长', ['很久', '小半年', '一年']],
      ],
      '承认不想做',
      '再准备',
    ),
  },
  {
    id: 1,
    numeral: 'I',
    name: '魔术师',
    lens: 'self',
    upright: reading(
      '你{设备}里有没有一个买了但没用的{东西}？',
      [
        ['设备', ['手机', '电脑']],
        ['东西', ['会员', 'App', '课程']],
      ],
      '用一次或退掉',
      '继续放着',
    ),
    reversed: reading(
      '今天有没有{一件事}，你明明会做，却说自己不会？',
      [['一件事', ['一个任务', '一个请求', '一个机会']]],
      '试一次',
      '先推掉',
    ),
  },
  {
    id: 2,
    numeral: 'II',
    name: '女祭司',
    lens: 'self',
    upright: reading(
      '今天有没有一个{场景}，你其实想拒绝，但答应了？',
      [['场景', ['请求', '安排', '邀请']]],
      '说一次不',
      '憋着',
    ),
    reversed: reading(
      '今天有没有{一件事}，你心里觉得不对，但还是做了？',
      [['一件事', ['一个决定', '一次答应', '一件小事']]],
      '停下来问自己',
      '忽略那个感觉',
    ),
  },
  {
    id: 3,
    numeral: 'III',
    name: '女皇',
    lens: 'others',
    upright: reading(
      '今天有没有人找你，你回了「{借口}」，但其实没那么忙？',
      [['借口', ['在忙', '等一下', '改天']]],
      '认真回一次',
      '用忙当借口',
    ),
    reversed: reading(
      '今天有没有{一件事}，你放下了自己的事？',
      [['一件事', ['一个请求', '一个任务', '一个邀约']]],
      '先做自己的',
      '有求必应',
    ),
  },
  {
    id: 4,
    numeral: 'IV',
    name: '皇帝',
    lens: 'world',
    upright: reading(
      '今天有没有一个 App 或网站，你给了{信息}但不知道它拿去干嘛？',
      [['信息', ['手机号', '通讯录', '位置', '相册']]],
      '查一次权限',
      '点同意',
    ),
    reversed: reading(
      '今天有没有{一件规矩}，你按它做了，但心里觉得不对？',
      [['一件规矩', ['一个流程', '一条规定', '一个默认设置']]],
      '问一句为什么',
      '照做',
    ),
  },
  {
    id: 5,
    numeral: 'V',
    name: '教皇',
    lens: 'others',
    upright: reading(
      '今天有没有{对象}跟你说话，你其实只听了一半？',
      [['对象', ['家人', '朋友', '同事']]],
      '听完一次',
      '边听边刷',
    ),
    reversed: reading(
      '今天有没有一个问题，你宁愿自己搜半小时，也不问{对象}？',
      [['对象', ['同事', '朋友', '家人']]],
      '开口问',
      '硬搜',
    ),
  },
  {
    id: 6,
    numeral: 'VI',
    name: '恋人',
    lens: 'others',
    upright: reading(
      '今天有没有{对象}，你只让他看到了你好的一面？',
      [['对象', ['朋友', '同事', '家人']]],
      '说一句实话',
      '继续演',
    ),
    reversed: reading(
      '今天有没有一个{选择}，你嘴上说随便，心里其实有答案？',
      [['选择', ['吃什么', '去哪', '做什么']]],
      '说出答案',
      '说随便',
    ),
  },
  {
    id: 7,
    numeral: 'VII',
    name: '战车',
    lens: 'self',
    upright: reading(
      '今天有没有{一件事}，你想了很久但没开始？',
      [['一件事', ['一个电话', '一封邮件', '一个决定', '一件小事']]],
      '先做五分钟',
      '再想',
    ),
    reversed: reading(
      '今天有没有{一件事}，你越急越做不好？',
      [['一件事', ['一个任务', '一个回复', '一个决定']]],
      '停五分钟',
      '硬推',
    ),
  },
  {
    id: 8,
    numeral: 'VIII',
    name: '力量',
    lens: 'self',
    upright: reading(
      '今天有没有一句{话}，你想说但咽回去了？',
      [['话', ['反驳', '抱怨', '伤人的话']]],
      '写下来',
      '发出去',
    ),
    reversed: reading(
      '今天有没有{一件事}，你其实撑不住了，但还在撑？',
      [['一件事', ['一个任务', '一段关系', '一种情绪']]],
      '说一次累',
      '硬扛',
    ),
  },
  {
    id: 9,
    numeral: 'IX',
    name: '隐士',
    lens: 'self',
    upright: reading(
      '今天有没有一段{时长}，是完全属于你自己的？',
      [['时长', ['十分钟', '半小时', '一个晚上']]],
      '留十分钟',
      '填满',
    ),
    reversed: reading(
      '今天有没有一个瞬间，你想找{对象}说话，但最后没开口？',
      [['对象', ['朋友', '家人', '同事']]],
      '发一条消息',
      '憋着',
    ),
  },
  {
    id: 10,
    numeral: 'X',
    name: '命运之轮',
    lens: 'world',
    upright: reading(
      '今天有没有{一件小事}，你把它当成了理所当然？',
      [['一件小事', ['一路绿灯', '正好赶上', '有人帮忙']]],
      '记下来',
      '略过',
    ),
    reversed: reading(
      '今天有没有{一件变化}，你后来觉得「还好发生了」？',
      [['一件变化', ['一个取消', '一个变更', '一个意外']]],
      '换个说法',
      '只看到坏处',
    ),
  },
  {
    id: 11,
    numeral: 'XI',
    name: '正义',
    lens: 'others',
    upright: reading(
      '今天有没有{一个人}，你对他和对别人，标准不太一样？',
      [['一个人', ['一个朋友', '一个同事', '一个家人']]],
      '一视同仁',
      '双标',
    ),
    reversed: reading(
      '今天有没有{一件事}，你觉得不公平，但你什么都没说？',
      [['一件事', ['一个安排', '一句话', '一个决定']]],
      '说一句',
      '算了',
    ),
  },
  {
    id: 12,
    numeral: 'XII',
    name: '倒吊人',
    lens: 'world',
    upright: reading(
      '今天有没有{一件事}，你急也没用，只能等？',
      [['一件事', ['一个回复', '一个结果', '一个决定']]],
      '先放下',
      '反复刷',
    ),
    reversed: reading(
      '今天有没有{一件事}，你越想越气？',
      [['一件事', ['一句话', '一个态度', '一件小事']]],
      '换个角度',
      '反复想',
    ),
  },
  {
    id: 13,
    numeral: 'XIII',
    name: '死神',
    lens: 'world',
    upright: reading(
      '今天有没有{一件东西}，你留着只是因为「万一有用」？',
      [['一件东西', ['一件衣服', '一个盒子', '一个文件', '一根线']]],
      '扔一件',
      '留着',
    ),
    reversed: reading(
      '今天有没有{一个对象}，你早就想删但一直没删？',
      [['一个对象', ['一个群', '一个联系人', '一个 App']]],
      '清理一个',
      '留着',
    ),
  },
  {
    id: 14,
    numeral: 'XIV',
    name: '节制',
    lens: 'world',
    upright: reading(
      '今天有没有{一笔小钱}，你花完就忘了？',
      [['一笔小钱', ['一杯奶茶', '一次打车', '一个外卖', '一个小玩意']]],
      '记一笔账',
      '无所谓',
    ),
    reversed: reading(
      '今天有没有{一件事}做过头，另一件完全没碰？',
      [['一件事', ['工作', '刷手机', '吃饭', '睡觉']]],
      '调一下',
      '继续',
    ),
  },
  {
    id: 15,
    numeral: 'XV',
    name: '恶魔',
    lens: 'self',
    upright: reading(
      '今天有没有{一件事}，你明知道不好但还是做了？',
      [['一件事', ['一次熬夜', '一次刷手机', '一顿吃太饱', '一次拖延']]],
      '承认一次',
      '假装没有',
    ),
    reversed: reading(
      '今天有没有一个{App}，用你的时间换了它的广告费？',
      [['App', ['短视频', '社交', '游戏', '购物']]],
      '关一次推送',
      '继续刷',
    ),
  },
  {
    id: 16,
    numeral: 'XVI',
    name: '塔',
    lens: 'world',
    upright: reading(
      '今天{一个计划}被打乱时，你的第一反应是什么？',
      [['一个计划', ['一个安排', '一个会议', '一次出门']]],
      '先接受',
      '硬扛',
    ),
    reversed: reading(
      '今天有没有{一个小信号}，让你看到一个更大的问题？',
      [['一个小信号', ['一个失误', '一次迟到', '一句抱怨']]],
      '记下来',
      '只修表面',
    ),
  },
  {
    id: 17,
    numeral: 'XVII',
    name: '星星',
    lens: 'others',
    upright: reading(
      '今天有没有一个人帮了你{一个小忙}，你没说谢谢？',
      [['一个小忙', ['带饭', '拿快递', '回了你一条消息', '帮你看了下东西']]],
      '补一句谢谢',
      '理所当然',
    ),
    reversed: reading(
      '今天有没有{一件事}，你为别人做了，但对方不知道？',
      [['一件事', ['一个帮忙', '一个让步', '一个提醒']]],
      '说出来一次',
      '憋着',
    ),
  },
  {
    id: 18,
    numeral: 'XVIII',
    name: '月亮',
    lens: 'world',
    upright: reading(
      '今天有没有一条{消息}，你信了但没查来源？',
      [['消息', ['新闻', '截图', '转发']]],
      '找到源头',
      '顺手转发',
    ),
    reversed: reading(
      '今天有没有为一个还没发生的{结果}，担心了很久？',
      [['结果', ['一个结果', '一个回复', '一个决定']]],
      '写下来',
      '反复想',
    ),
  },
  {
    id: 19,
    numeral: 'XIX',
    name: '太阳',
    lens: 'others',
    upright: reading(
      '今天有没有{对象}，你想夸但没说出口？',
      [['对象', ['朋友', '同事', '家人']]],
      '夸一句',
      '放着',
    ),
    reversed: reading(
      '今天有没有{对象}，你只回了「嗯」「哦」「好」？',
      [['对象', ['朋友', '同事', '家人']]],
      '多说一句',
      '敷衍',
    ),
  },
  {
    id: 20,
    numeral: 'XX',
    name: '审判',
    lens: 'others',
    upright: reading(
      '今天有没有{一句话}，你说完就后悔了？',
      [['一句话', ['一句反驳', '一句玩笑', '一句气话']]],
      '补一句',
      '装作没事',
    ),
    reversed: reading(
      '今天有没有{对象}，你一直在等他先开口？',
      [['对象', ['朋友', '家人', '同事']]],
      '先发一条',
      '继续等',
    ),
  },
  {
    id: 21,
    numeral: 'XXI',
    name: '世界',
    lens: 'world',
    upright: reading(
      '今天有没有{一件小事}，你做完应该表扬自己？',
      [['一件小事', ['一件拖了很久的事', '一个难回的消息', '一次早睡']]],
      '夸自己一句',
      '直接下一件',
    ),
    reversed: reading(
      '今天有没有{一件小事}，你图方便，给别人添了麻烦？',
      [['一件小事', ['插队', '外放', '占了位置', '留下垃圾']]],
      '改一次',
      '装没看见',
    ),
  },
];
export const TAROT_BY_ID = new Map(TAROT_CARDS.map((card) => [card.id, card]));
/** 三个隐藏视角各有一组牌；每天每组抽一张。 */
export const TAROT_LENS_CARDS: Record<TarotLens, number[]> = {
  self: [0, 1, 2, 7, 8, 9, 15],
  others: [3, 5, 6, 11, 17, 19, 20],
  world: [4, 10, 12, 13, 14, 16, 18, 21],
};
/** 把 `{key}` 全部换成词槽值；缺槽位时保留原文，方便测试发现文案错误。 */
export function fillSlots(reading: TarotReading, pick: (values: string[]) => string): string {
  return reading.slots.reduce(
    (text, slot) => text.split(`{${slot.key}}`).join(pick(slot.values)),
    reading.question,
  );
}
