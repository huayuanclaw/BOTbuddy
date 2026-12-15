// 早报内容池 + 农历算法（**由云函数 qq-bot-api/index.js 自动抽取**，勿手改）
// 抽取区间：第 22961–23460 行；来源保证与小程序端内容一致。
// 重新生成：node scripts/extract-daily-pools.js（见 desktop/scripts 同级约定）
// 已抽取：常量 31 个 / 函数 12 个
// ── 农历（标准 1900-2099 lunarInfo 算法，best-effort，异常时回退公历）──
const _LUNAR_INFO = [
  0x04bd8,0x04ae0,0x0a570,0x054d5,0x0d260,0x0d950,0x16554,0x056a0,0x09ad0,0x055d2,
  0x04ae0,0x0a5b6,0x0a4d0,0x0d250,0x1d255,0x0b540,0x0d6a0,0x0ada2,0x095b0,0x14977,
  0x04970,0x0a4b0,0x0b4b5,0x06a50,0x06d40,0x1ab54,0x02b60,0x09570,0x052f2,0x04970,
  0x06566,0x0d4a0,0x0ea50,0x06e95,0x05ad0,0x02b60,0x186e3,0x092e0,0x1c8d7,0x0c950,
  0x0d4a0,0x1d8a6,0x0b550,0x056a0,0x1a5b4,0x025d0,0x092d0,0x0d2b2,0x0a950,0x0b557,
  0x06ca0,0x0b550,0x15355,0x04da0,0x0a5b0,0x14573,0x052b0,0x0a9a8,0x0e950,0x06aa0,
  0x0aea6,0x0ab50,0x04b60,0x0aae4,0x0a570,0x05260,0x0f263,0x0d950,0x05b57,0x056a0,
  0x096d0,0x04dd5,0x04ad0,0x0a4d0,0x0d4d4,0x0d250,0x0d558,0x0b540,0x0b6a0,0x195a6,
  0x095b0,0x049b0,0x0a974,0x0a4b0,0x0b27a,0x06a50,0x06d40,0x0af46,0x0ab60,0x09570,
  0x04af5,0x04970,0x064b0,0x074a3,0x0ea50,0x06b58,0x055c0,0x0ab60,0x096d5,0x092e0,
  0x0c960,0x0d954,0x0d4a0,0x0da50,0x07552,0x056a0,0x0abb7,0x025d0,0x092d0,0x0cab5,
  0x0a950,0x0b4a0,0x0baa4,0x0ad50,0x055d9,0x04ba0,0x0a5b0,0x15176,0x052b0,0x0a930,
  0x07954,0x06aa0,0x0ad50,0x05b52,0x04b60,0x0a6e6,0x0a4e0,0x0d260,0x0ea65,0x0d530,
  0x05aa0,0x076a3,0x096d0,0x04afb,0x04ad0,0x0a4d0,0x1d0b6,0x0d250,0x0d520,0x0dd45,
  0x0b5a0,0x056d0,0x055b2,0x049b0,0x0a577,0x0a4b0,0x0aa50,0x1b255,0x06d20,0x0ada0,
  0x14b63,0x09370,0x049f8,0x04970,0x064b0,0x168a6,0x0ea50,0x06b20,0x1a6c4,0x0aae0,
  0x0a2e0,0x0d2e3,0x0c960,0x0d557,0x0d4a0,0x0da50,0x05d55,0x056a0,0x0a6d0,0x055d4,
  0x052d0,0x0a9b8,0x0a950,0x0b4a0,0x0b6a6,0x0ad50,0x055a0,0x0aba4,0x0a5b0,0x052b0,
  0x0b273,0x06930,0x07337,0x06aa0,0x0ad50,0x14b55,0x04b60,0x0a570,0x054e4,0x0d160,
  0x0e968,0x0d520,0x0daa0,0x16aa6,0x056d0,0x04ae0,0x0a9d4,0x0a2d0,0x0d150,0x0f252,
  0x0d520
]
function _lYearDays(y) { let s = 348; for (let i = 0x8000; i > 0x8; i >>= 1) s += (_LUNAR_INFO[y - 1900] & i) ? 1 : 0; return s + _leapDays(y) }
function _leapDays(y) { return _leapMonth(y) ? ((_LUNAR_INFO[y - 1900] & 0x10000) ? 30 : 29) : 0 }
function _leapMonth(y) { return _LUNAR_INFO[y - 1900] & 0xf }
function _monthDays(y, m) { return (_LUNAR_INFO[y - 1900] & (0x10000 >> m)) ? 30 : 29 }
function _solarToLunar(y, m, d) {
  const base = new Date(1900, 0, 31)
  const obj = new Date(y, m - 1, d)
  let offset = Math.round((obj - base) / 86400000)
  let temp = 0, i = 1900
  for (; i < 2100 && offset > 0; i++) { temp = _lYearDays(i); offset -= temp }
  if (offset < 0) { offset += temp; i-- }
  const year = i
  const leap = _leapMonth(year)
  let isLeap = false, month = 1
  for (let k = 1; k <= 12; k++) {
    if (leap > 0 && k === leap + 1 && !isLeap) { k--; isLeap = true; temp = _leapDays(year) }
    else temp = _monthDays(year, k)
    if (isLeap && k === leap + 1) isLeap = false
    offset -= temp
    if (offset <= 0) { month = k; break }
  }
  return { year, month, day: temp + offset, isLeap: isLeap && leap > 0 }
}
function _lunarStr(date) {
  try {
    const L = _solarToLunar(date.getFullYear(), date.getMonth() + 1, date.getDate())
    const monthNames = ['正','二','三','四','五','六','七','八','九','十','冬','腊']
    const day1 = ['初','十','廿','卅']
    const day2 = ['十','一','二','三','四','五','六','七','八','九']
    let mName = monthNames[(L.month - 1) % 12] + '月'
    if (L.isLeap) mName = '闰' + mName
    let dName
    if (L.day <= 10) dName = L.day === 10 ? '初十' : day1[0] + day2[L.day]
    else if (L.day < 20) dName = day1[1] + day2[L.day - 10]
    else if (L.day === 20) dName = '二十'
    else if (L.day < 30) dName = day1[2] + day2[L.day - 20]
    else dName = L.day === 30 ? '三十' : day1[3]
    const zodiac = ['鼠','牛','虎','兔','龙','蛇','马','羊','猴','鸡','狗','猪'][(L.year - 4) % 12]
    return `农历${mName}${dName} · ${zodiac}年`
  } catch (e) { return '' }
}

// ── 各模块内容生成（self-contained 词库）──
const _QUOTES = [
  { text: '生活不止眼前的苟且，还有诗和远方。', author: '高晓松' },
  { text: '人生如逆旅，我亦是行人。', author: '苏轼' },
  { text: '愿你走出半生，归来仍是少年。', author: '佚名' },
  { text: '所有的努力，都不会被辜负。', author: '佚名' },
  { text: '星光不问赶路人，时光不负有心人。', author: '佚名' },
  { text: '心之所向，素履以往。', author: '《诗经》' },
  { text: '不乱于心，不困于情，不畏将来，不念过往。', author: '丰子恺' },
  { text: '世界上只有一种真正的英雄主义，就是认清生活真相后依然热爱它。', author: '罗曼·罗兰' }
]
const _POEMS = [
  { text: '山重水复疑无路，柳暗花明又一村。', author: '陆游' },
  { text: '长风破浪会有时，直挂云帆济沧海。', author: '李白' },
  { text: '会当凌绝顶，一览众山小。', author: '杜甫' },
  { text: '海内存知己，天涯若比邻。', author: '王勃' },
  { text: '落霞与孤鹜齐飞，秋水共长天一色。', author: '王勃' }
]
const _JOKES = [
  '为什么程序员总是混淆万圣节和圣诞节？因为 Oct 31 = Dec 25。',
  '有一天，0 对 8 说：胖就胖吧，还系什么腰带！',
  '我的人生目标：每天开心，偶尔赚钱，经常吃饭。',
  '问：把大象装进冰箱总共分几步？答：三步——开门、装象、关门。',
  '熬夜对身体不好，所以我建议通宵。'
]
const _NEWS_POOL = [
  '📰 科技前沿：AI 大模型持续迭代，端侧推理成新热点',
  '🌍 绿色能源：多地推进光伏与储能落地，电价机制再优化',
  '💼 财经观察：消费市场稳步回暖，服务业景气回升',
  '🚀 航天动态：商业航天加速，卫星互联网进入组网期',
  '🏙️ 城市生活：多城试点 15 分钟便民生活圈',
  '📚 教育文化：全民阅读活动启动，数字馆藏免费开放'
]
// 历史上的今天·本地兜底精选（仅收录与原日期高度对应、可考的重大事件；
// 覆盖不到的日期且联网失败时，模块优雅省略，绝不展示与日期不符的随机内容）
const _HISTORY_FALLBACK = {
  '01-01': [{ year: 1912, text: '中华民国成立，孙中山就任临时大总统' }, { year: 1995, text: '世界贸易组织(WTO)正式运作' }],
  '01-08': [{ year: 1976, text: '周恩来总理逝世' }],
  '02-14': [{ year: 270, text: '圣瓦伦丁殉道，后演变为西方情人节' }],
  '03-08': [{ year: 1910, text: '国际劳动妇女节确立' }],
  '03-12': [{ year: 1925, text: '孙中山先生逝世' }],
  '04-01': [{ year: 1976, text: '苹果公司(Apple)成立' }],
  '05-01': [{ year: 1886, text: '芝加哥工人大罢工，五一国际劳动节起源' }],
  '05-04': [{ year: 1919, text: '五四运动爆发' }],
  '05-12': [{ year: 2008, text: '汶川发生8.0级特大地震' }],
  '06-01': [{ year: 1925, text: '国际儿童节确立' }],
  '07-01': [{ year: 1921, text: '中国共产党诞生纪念日' }, { year: 1997, text: '香港回归祖国' }],
  '07-07': [{ year: 1937, text: '卢沟桥事变，全面抗日战争爆发' }],
  '08-01': [{ year: 1927, text: '南昌起义，中国人民解放军建军节' }],
  '08-08': [{ year: 2008, text: '北京奥运会开幕' }],
  '09-03': [{ year: 1945, text: '中国人民抗日战争胜利纪念日' }],
  '09-18': [{ year: 1931, text: '九一八事变，日本侵占中国东北' }],
  '10-01': [{ year: 1949, text: '中华人民共和国成立' }],
  '10-10': [{ year: 1911, text: '武昌起义，辛亥革命爆发' }],
  '11-11': [{ year: 1918, text: '第一次世界大战停战' }],
  '12-12': [{ year: 1936, text: '西安事变' }],
  '12-20': [{ year: 1999, text: '澳门回归祖国' }],
  '12-25': [{ year: 1991, text: '苏联解体' }]
}
// 历史上的今天缓存集合（按 MM-DD 单文档存储；dateStr 用于过期检测，事件本身与年份无关可跨年复用）
const _HISTORY_CACHE_COL = 'daily_history_cache'
const _WEATHERS = [
  { text: '晴', temp: 24, icon: '☀️', suggestion: '适宜户外活动，注意防晒' },
  { text: '多云', temp: 21, icon: '⛅', suggestion: '体感舒适，适合出行' },
  { text: '小雨', temp: 18, icon: '🌧️', suggestion: '出门记得带伞' },
  { text: '阴', temp: 20, icon: '☁️', suggestion: '空气湿润，注意保暖' },
  { text: '局部阵雨', temp: 22, icon: '🌦️', suggestion: '午后或有雨，备把伞更安心' }
]
const _LUCKY_COLORS = ['红色', '蓝色', '绿色', '金色', '紫色', '橙色']
const _LUCKY_DIRS = ['东方', '南方', '西方', '北方', '东南', '西北']

// ── 早报扩展模块词库（v2 新增：让内容更丰富、可按群定制）──
const _GREETINGS = [
  '早安！新的一天，愿你被温柔以待 🌞',
  '起床啦～今天也要元气满满哦 ☀️',
  '清晨的第一缕光，送给努力的你 🌿',
  '早呀！把昨天的烦恼留在梦里，今天重新开始 ✨',
  '一杯温水，一份好心情，早安 🍵',
  '世界很大，慢慢来，早安 🕊️',
  '今天的你，比昨天更靠近想要的生活 🌻',
  '早安！记得对自己好一点 💛'
]
// 黄历宜忌：宜/忌 成对，按日期稳定选取
const _ALMANAC = [
  { yi: '出行、签约、表白', ji: '动土、争吵、熬夜' },
  { yi: '读书、理财、整理', ji: '冲动消费、拖延' },
  { yi: '运动、聚会、开工', ji: '懒散、抱怨' },
  { yi: '学习、规划、沟通', ji: '犹豫、内耗' },
  { yi: '早睡、存钱、打卡', ji: '暴饮暴食、刷手机' },
  { yi: '表白、求助、合作', ji: '孤军奋战、钻牛角尖' },
  { yi: '远行、面试、体检', ji: '讳疾忌医、冒险' }
]
// 每日成语：词 + 释义
const _IDIOMS = [
  { word: '厚积薄发', meaning: '长期积累，慢慢释放；形容功到自然成。' },
  { word: '行稳致远', meaning: '脚步稳才能走得远，比喻做事踏实长远。' },
  { word: '守正出奇', meaning: '守住正道，又能出奇制胜。' },
  { word: '笃行不怠', meaning: '切实地做、不懈怠，出自《中庸》。' },
  { word: '日拱一卒', meaning: '像小卒每天向前拱一步，比喻持续进步。' },
  { word: '精进不休', meaning: '专心进取、从不停歇。' },
  { word: '云淡风轻', meaning: '形容心境恬淡、不为外物所扰。' },
  { word: '海纳百川', meaning: '大海能容百川，比喻胸怀宽广。' }
]
// 每日英语：英文 + 中文
const _ENGLISH = [
  { en: 'The best time to start was yesterday. The second best is now.', zh: '最好的开始是昨天，其次是现在。' },
  { en: 'Small steps every day lead to big changes.', zh: '每天一小步，终将成大变。' },
  { en: 'Stay hungry, stay foolish.', zh: '求知若饥，虚心若愚。' },
  { en: 'Well begun is half done.', zh: '好的开始是成功的一半。' },
  { en: 'Action is the foundational key to all success.', zh: '行动是一切成功的根本钥匙。' },
  { en: 'Today is a gift, that is why it is called present.', zh: '今天是一份礼物，所以叫 present。' }
]
// 冷知识
const _TRIVIA = [
  '🐱 猫的呼噜声频率（25-150Hz）有助骨骼修复与镇痛。',
  '🌙 月亮正在以每年约 3.8 厘米的速度远离地球。',
  '🍌 香蕉其实是浆果，而草莓在植物学上不是莓。',
  '🧠 人脑约 73% 是水，重量约 1.4 公斤。',
  '🐝 蜜蜂用「摇摆舞」告诉同伴花蜜的方向与距离。',
  '🌊 海洋产生地球约一半的氧气。',
  '⏱️ 一天并非正好 24 小时，而是约 23 小时 56 分 4 秒（恒星日）。',
  '🦒 长颈鹿的脖子只有 7 块颈椎，和人类一样多。'
]
// 生活妙招
const _TIPS = [
  '🧊 煮鸡蛋时加少许盐，蛋壳更好剥。',
  '👕 白衬衫领口发黄，用牙膏轻刷再洗更干净。',
  '🍚 米饭煮硬了，加几滴植物油翻匀再焖片刻更松软。',
  '📱 手机卡顿，先清后台+重启，多半比换机管用。',
  '💡 长时间看屏，每 20 分钟远眺 6 米外 20 秒，护眼。',
  '🛏️ 睡前一小时少看蓝光屏幕，入睡更快。',
  '🍋 微波炉去味：放碗水加柠檬片加热 3 分钟即可。',
  '📦 收纳八字诀：常用在外、少用在上、同类成区。'
]

// 每日健康提示
const _HEALTH_TIPS = [
  '早起一杯温水，帮助身体唤醒代谢。',
  '久坐 1 小时，起来活动 5 分钟，保护腰椎。',
  '晚餐七分饱，睡前 3 小时尽量不进食。',
  '每天 7-8 小时睡眠，是免疫力的基础。',
  '多吃深色蔬菜，补充膳食纤维与维生素。',
  '压力大时做几次深呼吸，缓解交感神经兴奋。',
  '减少含糖饮料，用白开水或淡茶替代更佳。',
  '每天晒太阳 15 分钟，有助于维生素 D 合成。'
]

// 每日励志语录
const _MOTIVATIONS = [
  '你的未来藏在现在的努力里。',
  '不是看到希望才坚持，而是坚持了才看到希望。',
  '每天进步一点点，时间会给你答案。',
  '优秀的人，不是没烦恼，而是学会在烦恼中前行。',
  '把「我不会」改成「我可以学」。',
  '行动是治愈焦虑的最好方式。',
  '你只管努力，剩下的交给时间。',
  '每一次挑战，都是升级自己的机会。'
]

// 常见节日/纪念日（MM-DD → 名称），日期固定的传统节日与现代节日
const _FESTIVALS = {
  '01-01': '元旦',
  '02-14': '情人节',
  '03-08': '国际妇女节',
  '03-12': '植树节',
  '04-01': '愚人节',
  '05-01': '国际劳动节',
  '05-04': '青年节',
  '06-01': '国际儿童节',
  '07-01': '中国共产党成立纪念日 / 香港回归纪念日',
  '08-01': '中国人民解放军建军节',
  '09-10': '教师节',
  '10-01': '国庆节',
  '10-24': '程序员节',
  '11-11': '光棍节 / 购物节',
  '12-13': '国家公祭日',
  '12-25': '圣诞节'
}
// ── 每日早报 v3 扩充模块词库（本地，按日期稳定选取，无需外部接口）──
const _MOVIES = [
  { name: '肖申克的救赎', rating: 9.7, type: '剧情/励志' },
  { name: '阿甘正传', rating: 9.5, type: '剧情/爱情' },
  { name: '千与千寻', rating: 9.4, type: '动画/奇幻' },
  { name: '泰坦尼克号', rating: 9.5, type: '爱情/灾难' },
  { name: '这个杀手不太冷', rating: 9.4, type: '动作/剧情' },
  { name: '美丽人生', rating: 9.5, type: '剧情/战争' },
  { name: '星际穿越', rating: 9.4, type: '科幻/冒险' },
  { name: '盗梦空间', rating: 9.4, type: '科幻/悬疑' },
  { name: '忠犬八公的故事', rating: 9.4, type: '剧情/治愈' },
  { name: '楚门的世界', rating: 9.4, type: '剧情/科幻' },
  { name: '当幸福来敲门', rating: 9.2, type: '剧情/励志' },
  { name: '海上钢琴师', rating: 9.3, type: '剧情/音乐' },
  { name: '狮子王', rating: 9.1, type: '动画/冒险' },
  { name: '放牛班的春天', rating: 9.3, type: '剧情/音乐' }
]
const _BOOKS = [
  { name: '活着', author: '余华', desc: '一个人与他命运之间的友情' },
  { name: '三体', author: '刘慈欣', desc: '中国科幻的里程碑之作' },
  { name: '百年孤独', author: '马尔克斯', desc: '魔幻现实主义的巅峰' },
  { name: '小王子', author: '圣埃克苏佩里', desc: '写给大人的温柔童话' },
  { name: '解忧杂货店', author: '东野圭吾', desc: '穿越时空的温暖治愈' },
  { name: '人类简史', author: '尤瓦尔·赫拉利', desc: '从动物到上帝的旅程' },
  { name: '追风筝的人', author: '卡勒德·胡赛尼', desc: '关于救赎与友情的羁绊' },
  { name: '围城', author: '钱钟书', desc: '婚姻如围城，城外的人想进去' },
  { name: '月亮与六便士', author: '毛姆', desc: '理想与现实的拉扯' },
  { name: '平凡的世界', author: '路遥', desc: '普通人的奋斗史诗' },
  { name: '撒哈拉的故事', author: '三毛', desc: '自由灵魂的大漠足迹' },
  { name: '你当像鸟飞往你的山', author: '塔拉·韦斯特弗', desc: '教育如何重塑自我' }
]
const _RECIPES = [
  { name: '番茄炒蛋', difficulty: '简单', time: '10分钟', desc: '国民下饭神菜' },
  { name: '可乐鸡翅', difficulty: '简单', time: '20分钟', desc: '甜香入味，孩子最爱' },
  { name: '麻婆豆腐', difficulty: '简单', time: '15分钟', desc: '麻辣鲜香，超级下饭' },
  { name: '红烧肉', difficulty: '中等', time: '60分钟', desc: '肥而不腻入口即化' },
  { name: '清蒸鲈鱼', difficulty: '中等', time: '25分钟', desc: '鲜嫩清淡，营养不腻' },
  { name: '宫保鸡丁', difficulty: '简单', time: '20分钟', desc: '酸甜微辣，开胃下饭' },
  { name: '蒜蓉西兰花', difficulty: '简单', time: '10分钟', desc: '清淡爽脆，减脂友好' },
  { name: '紫菜蛋花汤', difficulty: '简单', time: '8分钟', desc: '暖胃快手汤' },
  { name: '葱油拌面', difficulty: '简单', time: '15分钟', desc: '葱香四溢，简单满足' },
  { name: '土豆炖牛肉', difficulty: '中等', time: '50分钟', desc: '软烂入味，暖身饱腹' },
  { name: '凉拌黄瓜', difficulty: '简单', time: '5分钟', desc: '爽口开胃，夏日必备' },
  { name: '虾仁蒸蛋', difficulty: '简单', time: '12分钟', desc: '滑嫩鲜美，老少咸宜' }
]
const _RIDDLES = [
  { q: '什么东西越洗越脏？', a: '水' },
  { q: '什么车永远寸步难行？', a: '风车' },
  { q: '什么布剪不断？', a: '瀑布' },
  { q: '什么动物你打死了它却流你的血？', a: '蚊子' },
  { q: '什么东西倒着走比正着走快？', a: '影子' },
  { q: '一年四季都盛开的花是什么花？', a: '塑料花' },
  { q: '什么人始终不敢洗澡？', a: '泥人' },
  { q: '什么东西天气越热它爬得越高？', a: '温度计' },
  { q: '什么东西明明是你的，别人却用得比你多？', a: '你的名字' },
  { q: '小明每天走同一条路上班，却从没去过公司，为什么？', a: '他是送快递的' },
  { q: '什么帽子不能戴？', a: '螺帽' },
  { q: '什么书在书店买不到？', a: '遗书' }
]
const _FITNESS = [
  { name: '俯卧撑', count: '3组×15个', desc: '锻炼胸肌与手臂' },
  { name: '深蹲', count: '4组×12个', desc: '强化下肢与核心' },
  { name: '平板支撑', count: '3组×60秒', desc: '收紧核心稳体态' },
  { name: '开合跳', count: '5组×30个', desc: '全身激活燃脂' },
  { name: '卷腹', count: '3组×20个', desc: '练出马甲线' },
  { name: '高抬腿', count: '4组×30秒', desc: '提升心率促循环' },
  { name: '靠墙静蹲', count: '3组×45秒', desc: '保护膝盖强腿力' },
  { name: '波比跳', count: '5组×10个', desc: '高效全身燃脂' },
  { name: '臀桥', count: '3组×15个', desc: '激活臀肌改善久坐' },
  { name: '弓步蹲', count: '3组×12个/腿', desc: '矫正腿型练平衡' },
  { name: '登山跑', count: '4组×30秒', desc: '核心+心肺双练' },
  { name: '拉伸放松', count: '全身10分钟', desc: '缓解僵硬防受伤' }
]

// ── 🌸 花卉内容池（「每日一花 / 花语花识 / 养护知识」三个模块的唯一数据源）──────
// 2026-10-06 扩充：12 → 60 种，每条补齐 别名 / 科属 / 花期 / 光照 / 浇水 / 花语 / 养护 / 小知识。
//   起因：用户要求「增加养花养护内容，和花卉知识，增加每日一花，每天介绍一种花卉，不能重复」。
//   原池只有 name / meaning / care 三个字段，介绍一朵花只剩两行，撑不起「每日一花」这个模块。
// ⚠️ 字段口径（云端 sections 与前端 pages/subscribe/daily#_moduleLines 都按这套读）：
//   name 花名 · alias 别名（可空）· family 科属 · bloom 花期 · light 光照 · water 浇水
//   meaning 花语 · care 养护要点 · tip 花卉小知识
// 🚨 数据必须真实：科属按当前分类学口径写（风信子/虎皮兰归天门冬科、发财树属锦葵科、
//    勿忘我市售多为补血草…），「常见的张冠李戴」写进 tip 澄清，绝不编造。
// ── 内容池载入（2026-10-06 外置到 data/*.json）──────────────────────────
// 用户要求「一年 365 天，每天介绍一种花卉不能重复」⇒ 花卉池与养护池都要 ≥366 条，
// 这个量级硬编码进 index.js 不可维护（改一条要动 1.3MB 的源码、还容易撞到别的改动）。
// 所以池子外置成 JSON，由 scripts/harvest-pools.js 负责「合并 → 去重 → 校验 → 注入」。
// ⚠️ 载入失败时**宁可空也不要崩**：空池只是不出该模块，崩了是整台云函数不可用。
function _loadJsonPool (rel, tag) {
  try {
    const m = require(rel)
    const arr = (m && Array.isArray(m.items)) ? m.items : (Array.isArray(m) ? m : null)
    if (!arr || !arr.length) { console.error('[pool] empty', tag, rel); return [] }
    return arr
  } catch (e) { console.error('[pool] load fail', tag, rel, (e && e.message) || e); return [] }
}

const _FLOWERS = _loadJsonPool('./data/flower-pool.json', 'flower')


// ── 🌿 养护知识池（2026-10-06 由 12 条扩到 30 条）─────────────────────────
// 原来每条只是一句原则（「见干见湿，不干不浇」）—— 谁都会说，但新手真正缺的是
// 「**怎么判断**干湿、错了会有什么症状、什么时候该停手」。所以扩写时按四类铺开：
//   ① 怎么判断（可执行动作）② 常见误区与成因 ③ 季节管理 ④ 病虫与应急
// 每条都是「能立刻照着做」的一句话，不写空泛口号。
const _PLANTCARE = _loadJsonPool('./data/plantcare-pool.json', 'plantcare')


// 「花语花识」相对「每日一花」的错位量 = **半个周期**。
// 🚨 为什么不是「错开一位」：错开 1 位虽然也不同日，但会变成「明天的主角今天先在花语花识里
//    露脸」—— 两个模块都开着的用户第二天就撞见同一朵花，第一反应是「重复了」。
//    错开半个周期 ⇒ 两个模块的内容在任意相邻 N/2 天内都不重叠，看起来才是两码事。
// ⚠️ 必须定义在 _FLOWERS 之后（要读它的长度）；池子增减时会自动跟着变，不必手改。
const FLOWER_SIDE_OFFSET = Math.floor(_FLOWERS.length / 2)

// ── 🔁 按天全池轮转（「每天换一个、不重复」的唯一实现）──────────────────────
// 与同区其它词库用的 `_hashMod(seedBase + 'x', N)` 有本质区别：**哈希是「随机取一」，不是「轮转」**。
//   随机取一在 N 天里必然碰撞（生日悖论：池子 60 条时约 40 天就会出现重复）
//   ⇒ 撑不起「每天介绍一种花卉，不能重复」这个承诺。
//   轮转则是「先把一副牌洗好，再按天发牌」：一个周期（= 池子大小）内每个元素**恰好出现一次**，
//   重复只会发生在周期与周期之间。
// 🚨 必须是**纯日期函数**（不看时刻）：早报 / 午报 / 晚报三个时段在同一天必须取到同一条，
//    否则用户同一天看到两种内容，会以为「重复了 / 乱跳」。
// 🚨 洗牌必须**确定性**（固定种子、与日期无关）⇒ 各云函数实例、各次调用、以及
//    「小程序预览」与「到点推送」两条路径拿到的顺序完全一致（本项目「预览必须等于实发」铁律）。
const _ROT_EPOCH_MS = Date.UTC(2026, 0, 1)   // 轮转基准日：北京时间 2026-01-01
// 「距基准日的天数」——用**北京日历**算（bj 的本地 getter 即东八区值，见 _bjNow）
function _bjDayIndex(bj) {
  const d = bj || _bjNow()
  return Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - _ROT_EPOCH_MS) / 86400000)
}
// xorshift32：纯 32 位整数运算（不碰浮点）⇒ 结果跨运行时、跨 Node 版本完全可复现
function _rotShuffle(pool) {
  const a = pool.slice()
  let s = 0x9E3779B9
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s }
  for (let i = a.length - 1; i > 0; i--) {
    const j = next() % (i + 1)
    const t = a[i]; a[i] = a[j]; a[j] = t
  }
  return a
}
const _ROT_DECKS = new Map()   // pool 引用 → 洗好的牌堆（进程内缓存：一次构建只洗一次）
function _rotPick(pool, dayIndex, offset) {
  const n = (pool && pool.length) || 0
  if (!n) return null
  let deck = _ROT_DECKS.get(pool)
  if (!deck) { deck = _rotShuffle(pool); _ROT_DECKS.set(pool, deck) }
  const d = Number.isFinite(dayIndex) ? dayIndex : 0
  // 负日序（基准日之前）也能落进 [0, n)：先取模再 +n 再取模
  const pos = (((d + (offset || 0)) % n) + n) % n
  return deck[pos]
}

const _HOROSCOPE_SIGNS = ['白羊座','金牛座','双子座','巨蟹座','狮子座','处女座','天秤座','天蝎座','射手座','摩羯座','水瓶座','双鱼座']
const _HOROSCOPE_FORTUNE = ['大吉','中吉','小吉','平稳','谨慎']

// 城市经纬度表（供 Open-Meteo 调用；不在表中的城市回退到模拟天气）
const _CITY_COORDS = {
  '北京': [39.9042, 116.4074], '上海': [31.2304, 121.4737], '广州': [23.1291, 113.2644],
  '深圳': [22.5431, 114.0579], '杭州': [30.2741, 120.1551], '成都': [30.5728, 104.0668],
  '武汉': [30.5928, 114.3055], '西安': [34.3416, 108.9398], '南京': [32.0603, 118.7969],
  '重庆': [29.5630, 106.5516], '苏州': [31.2989, 120.5853], '天津': [39.3434, 117.3616],
  '长沙': [28.2282, 112.9388], '青岛': [36.0671, 120.3826]
}

// WMO Weather interpretation codes（Open-Meteo）
function _weatherFromCode(code) {
  const map = {
    0: { text: '晴', icon: '☀️', suggestion: '阳光明媚，适宜户外活动' },
    1: { text: ' mainly clear', icon: '🌤️', suggestion: '以晴为主，体感舒适' },
    2: { text: '多云', icon: '⛅', suggestion: '云量较多，适合出行' },
    3: { text: '阴', icon: '☁️', suggestion: '天气阴沉，注意调节心情' },
    45: { text: '雾', icon: '🌫️', suggestion: '能见度较低，出行注意安全' },
    48: { text: '雾凇', icon: '🌫️', suggestion: '能见度较低，出行注意安全' },
    51: { text: '毛毛雨', icon: '🌦️', suggestion: '路面湿滑，外出带伞' },
    53: { text: '中毛毛雨', icon: '🌦️', suggestion: '路面湿滑，外出带伞' },
    55: { text: '大毛毛雨', icon: '🌦️', suggestion: '路面湿滑，外出带伞' },
    56: { text: '冻毛毛雨', icon: '🌨️', suggestion: '注意防寒防滑' },
    57: { text: '强冻毛毛雨', icon: '🌨️', suggestion: '注意防寒防滑' },
    61: { text: '小雨', icon: '🌧️', suggestion: '出门记得带伞' },
    63: { text: '中雨', icon: '🌧️', suggestion: '雨势中等，注意避雨' },
    65: { text: '大雨', icon: '🌧️', suggestion: '雨势较大，减少外出' },
    66: { text: '冻雨', icon: '🌨️', suggestion: '道路结冰，注意安全' },
    67: { text: '强冻雨', icon: '🌨️', suggestion: '道路结冰，注意安全' },
    71: { text: '小雪', icon: '🌨️', suggestion: '雪景虽美，注意保暖' },
    73: { text: '中雪', icon: '🌨️', suggestion: '注意防寒和交通安全' },
    75: { text: '大雪', icon: '❄️', suggestion: '雪势较大，减少不必要外出' },
    77: { text: '雪粒', icon: '🌨️', suggestion: '注意保暖' },
    80: { text: '阵雨', icon: '🌦️', suggestion: '随身携带雨具' },
    81: { text: '强阵雨', icon: '🌧️', suggestion: '注意防雨' },
    82: { text: '暴雨', icon: '⛈️', suggestion: '避免外出，注意安全' },
    85: { text: '阵雪', icon: '🌨️', suggestion: '注意防寒' },
    86: { text: '强阵雪', icon: '❄️', suggestion: '注意防寒和交通安全' },
    95: { text: '雷雨', icon: '⛈️', suggestion: '避免在空旷地带停留' },
    96: { text: '雷雨伴冰雹', icon: '⛈️', suggestion: '注意防雷防雹' },
    99: { text: '强雷雨伴冰雹', icon: '⛈️', suggestion: '尽量减少外出' }
  }
  return map[code] || { text: '多云', icon: '⛅', suggestion: '天气多变，适时增减衣物' }
}

// 调用 Open-Meteo 获取实时天气；失败返回 null，由调用方回退到模拟天气
// ── ☠️ 联网模块的**硬上限**（2026-10-05 定时早报/午报整轮全失败事故的根治项之一）──
// 约束：单次 `task/build` 必须在 qq-bot-api 的 **25s 函数超时**内返回，否则函数被强杀 ⇒ 一个 item 都发不出去。
// 已用共享缓存把「按目标重复抓取」去掉（3 遍 → 1 遍）；这里再给每个模块钉死上限：
//   天气 ≤6s、新闻 ≤8s、历史上的今天 ≤8s（4 源串行也超不过）
// ⇒ 单个正文的联网最坏 6 + 8 = 14s，留 11s 给查库 / 渲染 / 冷启动。
// 🚨 改大这些值前先算一遍：上限之和 + 余量 必须 < 函数超时（scripts/verify-task-build-budget.js 会拦）。
const DAILY_WEATHER_TIMEOUT_MS = 6000
const DAILY_NEWS_TIMEOUT_MS = 8000
const DAILY_HISTORY_TIMEOUT_MS = 8000
const DAILY_HISTORY_SRC_TIMEOUT_MS = 4000

// 给「可能长时间挂住」的取数加硬上限：到点即回落 fallback，**绝不把整个构建拖过函数超时**。
// 与 withTimeout 的区别：这里**不抛错**，只回落到调用方给的兜底值（构建期没有「失败重试」的语义）。
function _withBudget(promise, ms, fallback) {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => { if (!done) { done = true; resolve(fallback) } }, ms)
    Promise.resolve(promise).then(
      (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v) } },
      () => { if (!done) { done = true; clearTimeout(timer); resolve(fallback) } }
    )
  })
}

async function _dailyFetchWeather(city) {
  try {
    const coords = _CITY_COORDS[city || '北京']
    if (!coords) return null
    const [lat, lon] = coords
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai`
    const data = await _httpsGetJson(url, { 'Accept': 'application/json' }, DAILY_WEATHER_TIMEOUT_MS)
    if (!data || !data.current) return null
    const info = _weatherFromCode(data.current.weather_code)
    const maxTemp = (data.daily && data.daily.temperature_2m_max && data.daily.temperature_2m_max[0]) != null
      ? data.daily.temperature_2m_max[0] : (data.current.temperature_2m + 4)
    const minTemp = (data.daily && data.daily.temperature_2m_min && data.daily.temperature_2m_min[0]) != null
      ? data.daily.temperature_2m_min[0] : (data.current.temperature_2m - 5)
    return {
      city: city || '北京',
      text: info.text,
      icon: info.icon,
      suggestion: info.suggestion,
      temp: Math.round(data.current.temperature_2m) + '°C',
      high: Math.round(maxTemp) + '°C',
      low: Math.round(minTemp) + '°C',
      humidity: data.current.relative_humidity_2m,
      wind: data.current.wind_speed_10m
    }
  } catch (e) {
    console.warn('[daily] fetch weather failed:', e && e.message)
    return null
  }
}

module.exports = { _LUNAR_INFO, _QUOTES, _POEMS, _JOKES, _NEWS_POOL, _HISTORY_FALLBACK, _HISTORY_CACHE_COL, _WEATHERS, _LUCKY_COLORS, _LUCKY_DIRS, _GREETINGS, _ALMANAC, _IDIOMS, _ENGLISH, _TRIVIA, _TIPS, _HEALTH_TIPS, _MOTIVATIONS, _FESTIVALS, _MOVIES, _BOOKS, _RECIPES, _RIDDLES, _FITNESS, _FLOWERS, _PLANTCARE, _ROT_EPOCH_MS, _ROT_DECKS, _HOROSCOPE_SIGNS, _HOROSCOPE_FORTUNE, _CITY_COORDS, _lYearDays, _leapDays, _leapMonth, _monthDays, _solarToLunar, _lunarStr, _loadJsonPool, _bjDayIndex, _rotShuffle, _rotPick, _weatherFromCode, _withBudget, _solarToLunar, _lunarStr }
