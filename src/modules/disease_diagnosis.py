"""
花卉病害诊断模块
流程：
  1. 百度识别 → 确认植物品种
  2. 静态知识库 → 获取该植物已知病害
  3. AI 分析 → 结合品种上下文 + 用户描述诊断病因
  4. 合并输出 → 结构化诊断报告
"""
import logging
from typing import Optional
from .ai_client import ai_client
from .plant_recognition import identify_plant
from .disease_knowledge import get_plant_problems, match_symptoms, PLANT_PROBLEMS
from src.utils.logger import logger

# ── AI 诊断提示词 ────────────────────────────────────────────
_DIAGNOSIS_PROMPT = """你是一位专业花卉园艺师，擅长植物病害诊断。

已知植物：{plant_name}
该植物常见病害和虫害：
{kb_entries}

用户描述的症状：
{user_symptoms}

请根据以上信息，分析最可能的病害/问题，给出诊断结果。

请严格按以下格式回复（只回复格式内容，不要其他解释）：

【诊断结果】
{病害名称}

【典型症状匹配】
{列出与用户描述最吻合的2-3个症状}

【可能病因】
{用2-3句话解释最可能的病因}

【处理方案】
1. {第一步操作}
2. {第二步操作}
3. {第三步操作}

【注意事项】
{1-2句补充提醒}

【养护建议】
{根据当前季节（{month}月）给出1-2句养护提醒}

请注意：
- 如果信息不足以确诊，请给出最可能的2-3种推测
- 处理方案要具体可操作，不要泛泛而谈
- 涉及农药时请给出浓度和频率
- 如果判断不是病害而是养护问题（如浇水不当/光照问题），也请明确指出
"""


async def diagnose_plant(image_url: str, user_symptoms: str = "",
                        user_context: str = "") -> str:
    """
    病害诊断主流程

    :param image_url: 图片URL（来自QQ消息）
    :param user_symptoms: 用户描述的症状文字（可选）
    :param user_context: 用户补充的养护环境描述（可选）
    :return: 诊断报告文本
    """
    plant_name = ""
    kb_entries = ""

    # ── 步骤1：识别植物品种 ────────────────────────────────────
    try:
        result = await identify_plant(image_url=image_url)
        if result.get("success") and result.get("results"):
            top = result["results"][0]
            plant_name = top.get("name", "")
            score = top.get("score", 0)
            pct = f"{score * 100:.1f}%" if score else "未知"
            logger.info(f"病害诊断 - 识别到植物: {plant_name} ({pct})")
        else:
            plant_name = ""
            logger.warning("病害诊断 - 未识别到植物，将进行通用分析")
    except Exception as e:
        logger.warning(f"植物识别失败: {e}，跳过品种识别")
        plant_name = ""

    # ── 步骤2：查询静态知识库 ───────────────────────────────────
    plant_problems = {}
    if plant_name:
        plant_problems = get_plant_problems(plant_name)

    # 构建知识库摘要（供 AI 参考）
    if plant_problems:
        kb_parts = []
        for prob_name, prob in plant_problems.items():
            kb_parts.append(
                f"◆ {prob_name}：症状={prob['symptoms'][:60]}，"
                f"原因={prob['causes'][:40]}"
            )
        kb_entries = "\n".join(kb_parts)
    else:
        kb_entries = "无该植物详细病害知识库数据（请根据经验分析）"

    # ── 步骤3：补充症状关键词匹配 ──────────────────────────────
    matched_generic = []
    if user_symptoms:
        matched_generic = match_symptoms(user_symptoms)

    # ── 步骤4：AI 诊断 ─────────────────────────────────────────
    month = __import__("datetime").datetime.now().month

    # 构建症状文本
    symptom_text = user_symptoms if user_symptoms else "（用户未描述具体症状，请根据图片诊断）"
    if user_context:
        symptom_text += f"\n用户补充：{user_context}"
    if matched_generic:
        matched_names = "、".join(m["likely"] for m in matched_generic)
        symptom_text += f"\n关键词匹配可能的问题：{matched_names}"

    prompt = _DIAGNOSIS_PROMPT.format(
        plant_name=plant_name or "未知植物（请根据图片判断）",
        kb_entries=kb_entries,
        user_symptoms=symptom_text,
        month=month,
    )

    try:
        ai_reply = await ai_client.chat(
            user_id="disease_diagnosis",
            content=prompt
        )
        logger.info(f"AI 病害诊断完成: {plant_name or '未知植物'}")
    except Exception as e:
        logger.error(f"AI 诊断失败: {e}")
        ai_reply = None

    # ── 步骤5：组合输出 ─────────────────────────────────────────
    lines = []

    # 标题栏
    if plant_name:
        lines.append(f"🔍 **病害诊断报告**（识别：{plant_name}）")
    else:
        lines.append("🔍 **病害诊断报告**")

    lines.append("━━━━━━━━━━━━━━━━")

    # AI 诊断结果
    if ai_reply:
        # 清理 AI 回复中的 markdown 格式（保留关键格式）
        reply = ai_reply.strip()
        # 如果 AI 返回了标题，直接追加
        lines.append("")
        lines.append(reply)
    else:
        # AI 不可用时，用静态知识库兜底
        lines.append("")
        lines.append("⚠️ AI 诊断暂时不可用，以下是常见问题参考：")
        if plant_problems:
            for prob_name, prob in list(plant_problems.items())[:3]:
                lines.append(f"\n**{prob_name}**")
                lines.append(f"症状：{prob['symptoms'][:80]}...")
                lines.append(f"处理：{prob['treatment'][:80]}...")
        else:
            lines.append("请提供更多症状描述，或直接上传图片重新诊断。")

    # 附：知识库匹配结果（如果 AI 给出了诊断）
    if ai_reply and plant_problems and matched_generic:
        lines.append("")
        lines.append("─" * 24)
        lines.append("📚 **知识库参考**（可能相关的已知病害）")
        for m in matched_generic[:3]:
            lines.append(f"  • **{m['likely']}**：{m['quick_tip']}")

    lines.append("")
    lines.append("💡 以上为 AI 分析建议，如症状严重请咨询当地花卉市场专业人员")

    return "\n".join(lines)


def get_knowledge_summary(plant_name: str) -> str:
    """
    返回某植物的已知病害概览（供帮助提示使用）
    """
    problems = get_plant_problems(plant_name)
    if not problems:
        return ""

    lines = []
    for name in problems:
        lines.append(f"  • {name}")
    return "\n".join(lines)
