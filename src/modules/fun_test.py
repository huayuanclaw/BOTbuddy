"""
趣味测试模块 - 移植自小程序 funTest
功能：
  1. /人格   — 花语人格侧写（基于用户ID+日期确定性分配，5题测试逻辑）
  2. /幸运花 — 今日幸运花（每天更换，基于日期计算）
  3. /花语   — 花语百科（按花名查询，无参数返回随机条目）
  4. /占卜   — 今日花语占卜（情感/事业/运势，每天刷新）
"""
import hashlib
from datetime import date, datetime
from typing import Optional


# ─── 人格类型数据（来自 personalityData.js）────────────────────────
PERSONALITY_TYPES = {
    "rose": {
        "name": "玫瑰人格 · 热烈浪漫",
        "emoji": "🌹",
        "lucky_flower": "红玫瑰",
        "description": "你像一朵带刺的玫瑰，热烈、真诚、敢爱敢恨，永远对生活抱有激情。",
        "traits": ["浪漫主义者", "领导力强", "情感丰富"],
        "love_advice": "你渴望轰轰烈烈的爱情，但请记得偶尔收敛锋芒，柔软更动人。",
        "career_advice": "适合创意、艺术、公关等领域，你的感染力是最大优势。",
        "social_advice": "朋友眼中的小太阳，但别为了照顾所有人而委屈自己。",
        "keywords": ["热情", "真诚", "浪漫", "敢爱敢恨"],
    },
    "sunflower": {
        "name": "向日葵人格 · 阳光治愈",
        "emoji": "🌻",
        "lucky_flower": "向日葵",
        "description": "你像永远向阳的向日葵，乐观、幽默，是朋友圈里的小太阳。",
        "traits": ["乐观开朗", "感染力强", "行动派"],
        "love_advice": "你的阳光会吸引很多人，但别忘了给最爱的人专属的温暖。",
        "career_advice": "教育、销售、新媒体，你的热情能点亮整个团队。",
        "social_advice": "大家都喜欢和你相处，学会拒绝也是一种成长哦。",
        "keywords": ["乐观", "幽默", "向阳", "治愈他人"],
    },
    "lily": {
        "name": "百合人格 · 优雅治愈",
        "emoji": "🌷",
        "lucky_flower": "百合花",
        "description": "你像清雅的百合，温柔细腻，总能给人带来内心的平静。",
        "traits": ["善解人意", "艺术气质", "内心坚韧"],
        "love_advice": "你适合细水长流的感情，请勇敢表达自己的需求。",
        "career_advice": "心理咨询、设计、医护行业，你的共情力是天赐礼物。",
        "social_advice": "你是绝佳的倾听者，但也需要找到能倾听你的人。",
        "keywords": ["温柔", "细腻", "优雅", "治愈系"],
    },
    "dandelion": {
        "name": "蒲公英人格 · 自由冒险",
        "emoji": "🌾",
        "lucky_flower": "蒲公英",
        "description": "你像自由的蒲公英，热爱探索，不受束缚，对世界充满好奇。",
        "traits": ["冒险精神", "适应力强", "独立自主"],
        "love_advice": "你需要一个懂得给你空间的伴侣，共同成长比束缚更美。",
        "career_advice": "旅行博主、摄影、自由职业，你的可能性无限大。",
        "social_advice": "朋友喜欢和你一起旅行，你的故事总能带来新鲜感。",
        "keywords": ["自由", "冒险", "独立", "好奇心"],
    },
}

PERSONALITY_ORDER = ["rose", "sunflower", "lily", "dandelion"]


# ─── 今日幸运花池（含花名/花语/emoji）────────────────────────────
LUCKY_FLOWERS = [
    {"name": "向日葵", "emoji": "🌻", "language": "憧憬与希望", "tip": "今天充满正能量，勇敢追求目标吧！"},
    {"name": "玫瑰", "emoji": "🌹", "language": "爱与热情", "tip": "感情运旺盛，大胆表白你的心意！"},
    {"name": "薰衣草", "emoji": "💜", "language": "等待爱情", "tip": "耐心是今日最大的智慧，静待花开。"},
    {"name": "樱花", "emoji": "🌸", "language": "生命之美", "tip": "珍惜当下，美好稍纵即逝。"},
    {"name": "百合", "emoji": "🌷", "language": "纯洁与祝福", "tip": "贵人运佳，今天适合向他人请教。"},
    {"name": "雏菊", "emoji": "🌼", "language": "天真与活力", "tip": "保持童心，今天做一件有趣的事。"},
    {"name": "紫罗兰", "emoji": "🔮", "language": "永恒之美", "tip": "创意爆发，适合开始新项目。"},
    {"name": "茉莉", "emoji": "🤍", "language": "清纯温柔", "tip": "平静度过，适合整理思绪和计划。"},
    {"name": "荷花", "emoji": "🪷", "language": "出淤泥而不染", "tip": "保持初心，困难中见真章。"},
    {"name": "蒲公英", "emoji": "🌬️", "language": "随风飞翔的梦想", "tip": "放开束缚，尝试新事物！"},
    {"name": "牡丹", "emoji": "🌺", "language": "富贵圆满", "tip": "财运亨通，适合重要决策。"},
    {"name": "栀子花", "emoji": "🌿", "language": "永恒的爱", "tip": "深化与重要之人的关系。"},
    {"name": "郁金香", "emoji": "🌷", "language": "爱的告白", "tip": "勇敢说出心中话，今天时机正好。"},
    {"name": "梅花", "emoji": "❄️", "language": "坚韧不拔", "tip": "越是困难，越要坚持，你会成功！"},
    {"name": "桂花", "emoji": "🌟", "language": "高贵与芬芳", "tip": "贵人相助，好好把握机会。"},
    {"name": "杜鹃", "emoji": "🌸", "language": "思念与乡愁", "tip": "联系久未联系的朋友，TA在想你。"},
    {"name": "水仙", "emoji": "💧", "language": "吉祥如意", "tip": "今日事今日毕，行动力超强！"},
    {"name": "兰花", "emoji": "🪴", "language": "高洁典雅", "tip": "专注内心修炼，智慧提升日。"},
    {"name": "菊花", "emoji": "🌼", "language": "长寿与吉祥", "tip": "健康为本，今天好好照顾自己。"},
    {"name": "海棠", "emoji": "🌺", "language": "游子思乡", "tip": "回归家庭，陪伴家人是今日功课。"},
    {"name": "桃花", "emoji": "🍑", "language": "爱情与运气", "tip": "桃花运来了，出门多笑笑！"},
    {"name": "丁香", "emoji": "💜", "language": "初恋的心跳", "tip": "保持新鲜感，旧事物也有新视角。"},
    {"name": "木棉", "emoji": "🔥", "language": "英雄气概", "tip": "面对挑战，勇敢就是你的超能力！"},
    {"name": "蔷薇", "emoji": "🌹", "language": "爱与美的结合", "tip": "展现你的魅力，今天光芒四射。"},
    {"name": "满天星", "emoji": "⭐", "language": "永恒的爱", "tip": "即使是小事，今天也有大意义。"},
    {"name": "铃兰", "emoji": "🔔", "language": "幸福归来", "tip": "好消息即将到来，放开心扉迎接！"},
    {"name": "仙客来", "emoji": "🌸", "language": "内敛的美", "tip": "低调行事，韬光养晦等时机。"},
    {"name": "凤仙花", "emoji": "🌺", "language": "别碰我", "tip": "设立边界，保护好自己的能量。"},
    {"name": "彼岸花", "emoji": "🔴", "language": "悲伤的回忆", "tip": "放下过去，新的开始从今天起。"},
    {"name": "勿忘我", "emoji": "💙", "language": "请不要忘记我", "tip": "联系老朋友，情谊长存。"},
    {"name": "波斯菊", "emoji": "🌸", "language": "纯洁少女心", "tip": "心态年轻，快乐就是最好的礼物。"},
]


# ─── 花语百科（详细版）──────────────────────────────────────────
FLOWER_LANGUAGE_DB = {
    "玫瑰": "爱情、热情与美丽。红玫瑰代表热烈的爱，粉玫瑰代表温柔的爱，白玫瑰代表纯洁，黄玫瑰代表友情。",
    "向日葵": "忠诚、信念与朝气。象征追求光明，代表积极乐观的人生态度。",
    "百合": "纯洁、神圣与祝福。白百合常用于婚礼，象征新娘的纯洁。",
    "薰衣草": "等待爱情、幸运与宁静。紫色薰衣草是浪漫与神秘的象征。",
    "樱花": "生命之美、无常与青春。樱花短暂盛开，象征珍惜当下。",
    "郁金香": "爱的告白。红郁金香代表热情的爱，黄郁金香代表无望的爱，紫郁金香代表永久的爱。",
    "雏菊": "天真、活泼与希望。白色雏菊代表纯洁，黄色代表快乐。",
    "茉莉": "清纯、优雅与爱的思念。茉莉花香清幽，代表温柔体贴。",
    "荷花": "出淤泥而不染，清廉高洁。象征纯洁的心灵。",
    "牡丹": "富贵吉祥、繁荣昌盛。是中国的国花，雍容华贵的象征。",
    "兰花": "高洁、典雅、品格高尚。君子之花，代表文人风骨。",
    "菊花": "长寿、吉祥与坚韧。重阳节赏菊是中华传统文化习俗。",
    "梅花": "坚韧不屈、傲骨铮铮。凌寒独自开，象征迎难而上。",
    "桂花": "高贵、吉祥与友好。金桂飘香象征好运连连。",
    "丁香": "初恋的心跳、纯真的爱。常出现在诗歌中，代表思念。",
    "满天星": "纯洁、关心、永恒的爱。常与玫瑰搭配，烘托浪漫氛围。",
    "勿忘我": "真挚的爱情、请不要忘记我。适合送给挚友与爱人。",
    "铃兰": "幸福归来、纯洁之爱。法国传统幸运之花，5月1日铃兰节。",
    "蔷薇": "爱与美的结合、热情奔放。比玫瑰更奔放的爱之象征。",
    "木棉": "英雄气概、珍惜身边的人。广州市花，代表英雄与阳刚。",
    "桃花": "爱情运势与好运。桃花运代表有缘人相遇的时机。",
    "彼岸花": "悲伤的回忆与生死轮回。花开时叶落，叶展时花谢。",
    "海棠": "游子思乡、温柔体贴。苏东坡「只恐夜深花睡去」的海棠。",
    "水仙": "吉祥如意、高洁自爱。春节期间象征好兆头。",
    "杜鹃": "思念与乡愁。杜鹃啼血，代表对故乡和亲人的思念。",
    "栀子花": "永恒的爱、喜悦与平和。清香淡雅，象征幸福的守候。",
    "蒲公英": "随风飞翔的梦想，无拘无束，勇于冒险。",
    "荷花": "高洁纯净，出淤泥而不染，表示清廉高洁的品格。",
    "紫罗兰": "永恒之美与忠诚。代表永不凋零的爱意。",
    "波斯菊": "少女的纯真，活泼烂漫的青春气息。",
    "仙客来": "腼腆美、含蓄之爱。内敛而优雅的情感表达。",
}

# 占卜签文数据
FORTUNE_TEXTS = {
    "excellent": [
        ("💕 感情运", "桃花朵朵开，有缘人近在咫尺，主动出击，缘分自来。"),
        ("💼 事业运", "贵人相扶，大展宏图正当时，凡事顺遂，喜讯连连。"),
        ("🍀 今日运势", "诸事皆宜，如有心动之事，大胆去做，吉星高照！"),
    ],
    "good": [
        ("💕 感情运", "心有所属，保持真诚，感情渐渐升温，好事将近。"),
        ("💼 事业运", "稳中有进，认真耕耘必有收获，贵人偶有相助。"),
        ("🍀 今日运势", "整体平稳向好，把握机会，行动力是今日关键词。"),
    ],
    "normal": [
        ("💕 感情运", "感情平淡如水，多一些陪伴与沟通，情感自会升温。"),
        ("💼 事业运", "按部就班，脚踏实地，今日适合处理积压已久的事务。"),
        ("🍀 今日运势", "平平稳稳也是福，修身养性，静待时机。"),
    ],
    "caution": [
        ("💕 感情运", "感情需要耐心呵护，今日易有误会，多倾听少争辩。"),
        ("💼 事业运", "事业遇小阻，切忌冲动，冷静分析方能化解。"),
        ("🍀 今日运势", "小心谨慎，避免冒险，低调行事反而顺遂。"),
    ],
}

FORTUNE_LEVELS = ["excellent", "excellent", "good", "good", "good", "normal", "normal", "normal", "caution"]
FORTUNE_LEVEL_LABELS = {
    "excellent": "🌟 大吉",
    "good": "✨ 中吉",
    "normal": "☁️ 小吉",
    "caution": "🌙 宜静",
}


def _hash_int(seed: str) -> int:
    """对字符串取哈希，返回正整数"""
    return int(hashlib.md5(seed.encode()).hexdigest(), 16)


# ─── 功能函数 ────────────────────────────────────────────────────

def get_personality(user_id: str) -> str:
    """
    根据用户ID+当日日期，确定性地返回花语人格侧写。
    每天会"换"一次人格，但同一天同一用户结果固定。
    """
    today = date.today().isoformat()
    seed = f"{user_id}:{today}"
    idx = _hash_int(seed) % len(PERSONALITY_ORDER)
    ptype = PERSONALITY_ORDER[idx]
    p = PERSONALITY_TYPES[ptype]

    traits_str = " · ".join(p["traits"])
    keywords_str = "、".join(p["keywords"])

    return f"""{p['emoji']} **{p['name']}**

{p['description']}

🔑 **性格关键词**：{keywords_str}
✨ **三大特质**：{traits_str}
🍀 **幸运花**：{p['lucky_flower']}

💕 **恋爱建议**
{p['love_advice']}

💼 **事业指南**
{p['career_advice']}

👥 **社交锦囊**
{p['social_advice']}

> 每天结果不同，明日再测看看变化吧～"""


def get_daily_lucky_flower(user_id: str = "") -> str:
    """
    今日幸运花：基于日期（+ 可选用户ID）每天更换。
    """
    today = date.today().isoformat()
    seed = f"lucky:{today}:{user_id}"
    idx = _hash_int(seed) % len(LUCKY_FLOWERS)
    f = LUCKY_FLOWERS[idx]

    return f"""{f['emoji']} **今日幸运花：{f['name']}**

🌸 **花语**：{f['language']}

💡 **每日提示**：{f['tip']}

> 明天再来，幸运花会换哦 🌿"""


def get_flower_language(flower_name: Optional[str] = None) -> str:
    """
    查询花语。有花名则精确查，无则返回随机一条。
    """
    if not flower_name:
        today = date.today().isoformat()
        idx = _hash_int(f"random_flower:{today}") % len(LUCKY_FLOWERS)
        f = LUCKY_FLOWERS[idx]
        full = FLOWER_LANGUAGE_DB.get(f["name"], f['language'])
        return f"""{f['emoji']} **{f['name']}**

🌸 **花语**：{full}

发送 `/花语 <花名>` 可查询任意花的花语
（如：/花语 玫瑰、/花语 薰衣草）"""

    # 模糊匹配
    matched = None
    for key in FLOWER_LANGUAGE_DB:
        if flower_name in key or key in flower_name:
            matched = key
            break

    if matched:
        meaning = FLOWER_LANGUAGE_DB[matched]
        # 找 emoji
        emoji = "🌸"
        for lf in LUCKY_FLOWERS:
            if lf["name"] == matched:
                emoji = lf["emoji"]
                break
        return f"""{emoji} **{matched}**

🌸 **花语**：{meaning}"""
    else:
        return f"""🔍 暂未收录「{flower_name}」的花语

试试这些花：玫瑰、向日葵、百合、薰衣草、樱花、郁金香、茉莉、荷花、牡丹、兰花、梅花…

发送 `/花语` 可随机浏览今日推荐花语 🌸"""


def get_fortune(user_id: str) -> str:
    """
    今日占卜：基于用户ID + 日期，生成今日情感/事业/运势占卜。
    """
    today = date.today().isoformat()
    date_obj = datetime.now()
    
    # 确定性地选择运势等级
    seed = f"fortune:{user_id}:{today}"
    level_idx = _hash_int(seed) % len(FORTUNE_LEVELS)
    level = FORTUNE_LEVELS[level_idx]
    level_label = FORTUNE_LEVEL_LABELS[level]

    # 今日幸运花
    lucky_seed = f"lucky:{today}:{user_id}"
    lucky_idx = _hash_int(lucky_seed) % len(LUCKY_FLOWERS)
    lucky_f = LUCKY_FLOWERS[lucky_idx]

    # 幸运数字
    lucky_num = _hash_int(f"num:{user_id}:{today}") % 9 + 1
    lucky_color_list = ["红色", "橙色", "黄色", "绿色", "蓝色", "紫色", "粉色", "白色", "金色"]
    lucky_color = lucky_color_list[_hash_int(f"color:{user_id}:{today}") % len(lucky_color_list)]

    texts = FORTUNE_TEXTS[level]
    detail_lines = "\n\n".join([f"{label}\n{body}" for label, body in texts])

    return f"""🌸 **今日花语占卜** · {date_obj.strftime('%m月%d日')}

**运势：{level_label}**
🍀 幸运花：{lucky_f['emoji']} {lucky_f['name']}（{lucky_f['language']}）
🔢 幸运数字：{lucky_num}
🎨 幸运色：{lucky_color}

{detail_lines}

> 每天只能占卜一次，明日再来 🌿"""
