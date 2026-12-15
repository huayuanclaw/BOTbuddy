"""
QQ Bot API 客户端 - 封装所有 REST API 调用
支持：频道消息、群消息、C2C消息、私信、群管理、富媒体上传
"""
import aiohttp
import asyncio
import json
from src.modules.token_manager import token_manager
from src.utils.config import config
from src.utils.logger import logger


class BotAPI:
    """QQ Bot REST API 客户端"""

    def __init__(self):
        pass  # api_base 懒加载，避免 config.load() 之前读取

    @property
    def _base(self) -> str:
        """懒加载 api_base，确保 config.load() 之后才读取"""
        return config.api_base

    async def _headers(self) -> dict:
        token = await token_manager.get_token()
        return {
            "Authorization": f"QQBot {token}",
            "Content-Type": "application/json"
        }

    async def _request(self, method: str, path: str, **kwargs):
        url = f"{self._base}{path}"
        headers = await self._headers()
        try:
            async with aiohttp.ClientSession() as session:
                async with session.request(
                    method, url, headers=headers,
                    timeout=aiohttp.ClientTimeout(total=15), **kwargs
                ) as resp:
                    # 兼容 QQ 平台部分接口返回 text/plain（如互动回调
                    # PUT /interactions/{id} 返回 HTTP 200 + Content-Type:
                    # text/plain），直接 resp.json() 会因 mimetype 非
                    # application/json 抛 "Attempt to decode JSON with
                    # unexpected mimetype"。改为先读文本再 json.loads。
                    text = await resp.text()
                    data = None
                    if text and text.strip():
                        try:
                            data = json.loads(text)
                        except Exception:
                            data = {"_raw_text": text}
                    if data is None:
                        data = {}
                    if resp.status not in (200, 201, 204):
                        logger.warning(f"API 请求 {method} {path} 返回 {resp.status}: {data}")
                    return data
        except Exception as e:
            logger.error(f"API 请求异常 {method} {path}: {e}")
            raise

    # ─────────────────────────────────────────────
    # 消息发送
    # ─────────────────────────────────────────────

    async def send_channel_message(self, channel_id: str, content: str = "",
                                   msg_id: str = None, image: str = None,
                                   markdown: dict = None, ark: dict = None,
                                   media: dict = None,
                                   keyboard: dict = None,
                                   client_msg_id: str = None) -> dict:
        """向子频道发送消息

        :param msg_id: 被动回复模式（引用原始消息，只能回复一次）
        :param client_msg_id: 主动推送模式（独立消息ID，需唯一）
        :param markdown: Markdown 消息体（dict）— 频道默认不带 Markdown 权限，
                         调用方需要先在管理端开通频道 Markdown 能力，否则降级为 content
        """
        import uuid
        payload = {}
        if msg_id:
            payload["msg_id"] = msg_id
        elif client_msg_id:
            payload["msg_id"] = client_msg_id
        else:
            # 主动推送场景：必须带 msg_id（QQ 官方要求唯一）
            payload["msg_id"] = str(uuid.uuid4())
        if markdown:
            payload["markdown"] = markdown
        elif ark:
            payload["ark"] = ark
        else:
            payload["content"] = content
        if image:
            payload["image"] = image
        if media:
            payload["media"] = media
        if keyboard:
            payload["keyboard"] = keyboard
        return await self._request("POST", f"/channels/{channel_id}/messages", json=payload)

    async def send_group_message(self, group_openid: str, content: str = "",
                                 msg_id: str = None, msg_type: int = None,
                                 markdown: dict = None, ark: dict = None,
                                 media: dict = None,
                                 keyboard: dict = None,
                                 client_msg_id: str = None) -> dict:
        """向 QQ 群发送消息（被动回复 或 主动推送）

        :param msg_id: 被动回复模式（引用原始消息，只能回复一次）
        :param client_msg_id: 主动推送模式（独立消息ID，需唯一，用于群成员变动等非消息事件）
        """
        import uuid
        payload = {}
        if msg_id:
            payload["msg_id"] = msg_id
        elif client_msg_id:
            payload["client_msg_id"] = client_msg_id
        else:
            # 主动推送必须带 client_msg_id，自动生成一个
            payload["client_msg_id"] = str(uuid.uuid4())
        if markdown:
            payload["msg_type"] = 2
            payload["markdown"] = markdown
        elif ark:
            payload["msg_type"] = 3
            payload["ark"] = ark
        elif media:
            # 有 media 时必须用 msg_type=7（富媒体）
            payload["msg_type"] = 7 if msg_type is None else msg_type
            payload["content"] = content
        else:
            payload["msg_type"] = 0 if msg_type is None else msg_type
            payload["content"] = content
        if media:
            payload["media"] = media
        if keyboard:
            payload["keyboard"] = keyboard
        r = await self._request("POST", f"/v2/groups/{group_openid}/messages", json=payload)
        # Markdown 历史记录（控制面板历史列表用）：发送成功才记录
        if markdown:
            try:
                from src.modules.md_history import record_md_sent
                sent_id = ""
                if isinstance(r, dict):
                    sent_id = str(r.get("id") or r.get("msg_id") or "")
                record_md_sent("group", group_openid, sent_id, (markdown or {}).get("content", ""))
            except Exception:
                pass
        return r

    async def recall_group_message(self, group_openid: str, message_id: str) -> dict:
        """撤回群消息（API v2：DELETE /v2/groups/{group_openid}/messages/{message_id}）

        ⚠️ 只能撤回机器人自己发送的消息；发送超过 2 分钟不可撤回
           （errcode 40064004）。成功返回 HTTP 200 无响应体。
        端点：DELETE /v2/groups/{group_openid}/messages/{message_id}
        """
        return await self._request(
            "DELETE", f"/v2/groups/{group_openid}/messages/{message_id}"
        )

    async def recall_c2c_message(self, openid: str, message_id: str) -> dict:
        """撤回机器人发送给用户的单聊消息（DELETE /v2/users/{openid}/messages/{message_id}）。

        ⚠️ 仅能撤回机器人自己发送的消息；发送超过 2 分钟不可撤回（errcode 40064004）。
        成功返回 HTTP 200/204，响应体可能为空，需兼容空 JSON。
        """
        url = f"{self._base}/v2/users/{openid}/messages/{message_id}"
        try:
            async with aiohttp.ClientSession() as session:
                async with session.delete(
                    url, headers=await self._headers(),
                    timeout=aiohttp.ClientTimeout(total=15)
                ) as resp:
                    status = resp.status
                    try:
                        data = await resp.json()
                    except Exception:
                        data = {}
                    if status in (200, 204):
                        return {"ok": True, "status": status, "result": data}
                    return {"ok": False, "status": status,
                            "error": data or f"撤回失败 HTTP {status}"}
        except Exception as e:
            return {"ok": False, "error": f"{type(e).__name__}: {e}"}

    async def send_c2c_message(self, openid: str, content: str = "",
                              msg_id: str = None, msg_type: int = None,
                              media: dict = None, client_msg_id: str = None,
                              markdown: dict = None, ark: dict = None,
                              keyboard: dict = None) -> dict:
        """
        向用户发送 C2C 私聊消息
        :param msg_id: 被动回复模式（引用原始消息，只能回复一次）
        :param client_msg_id: 主动推送模式（独立消息ID，需唯一）
        :param msg_type: 消息类型：0=文本, 2=Markdown, 3=Ark, 7=富媒体, 不传自动判断
        :param markdown: Markdown 消息结构
        :param ark: Ark 模板消息结构
        :param keyboard: 消息按钮结构（需配合 markdown 使用）
        """
        import uuid
        # 自动判断 msg_type
        if msg_type is None:
            if ark:
                msg_type = 3
            elif markdown:
                msg_type = 2
            elif media:
                msg_type = 7
            else:
                msg_type = 0
        payload = {"content": content, "msg_type": msg_type}
        if markdown:
            payload["markdown"] = markdown
        if ark:
            payload["ark"] = ark
        if keyboard:
            payload["keyboard"] = keyboard
        if msg_id:
            payload["msg_id"] = msg_id
        if client_msg_id:
            payload["client_msg_id"] = client_msg_id
        elif not msg_id:
            # 主动推送时必须提供 clientMsgId
            payload["client_msg_id"] = str(uuid.uuid4())
        if media:
            payload["media"] = media
        r = await self._request("POST", f"/v2/users/{openid}/messages", json=payload)
        # Markdown 历史记录（控制面板历史列表用）：发送成功才记录
        if markdown:
            try:
                from src.modules.md_history import record_md_sent
                sent_id = ""
                if isinstance(r, dict):
                    sent_id = str(r.get("id") or r.get("msg_id") or "")
                record_md_sent("c2c", openid, sent_id, (markdown or {}).get("content", ""))
            except Exception:
                pass
        return r

    async def send_c2c_stream_message(self, openid: str, content_type: str = "markdown",
                                      segments: list = None, msg_id: str = None,
                                      event_id: str = None, msg_seq: int = 1,
                                      is_wakeup: bool = False,
                                      input_mode: str = "replace") -> dict:
        """流式发送单聊消息（POST /v2/users/{openid}/stream_messages）。

        将 segments 分段逐片下发：首片由服务端生成 stream_msg_id 并返回，后续片携带该 id 串联。
        默认 replace 模式（与官方示例一致）：content_raw 为「当前全量正文」，
        每片在前一片基础上追加（累积前缀），规避 append 模式触发 50015001 系统繁忙。

        :param content_type: text | markdown
        :param segments: 内容分片列表（按段落/空白行拆分）
        :param msg_id / event_id: 被动回复时二选一
        :param msg_seq: 去重序号
        :param is_wakeup: 是否为互动召回消息（true 时不校验 msg_id/event_id 有效期）
        :param input_mode: replace（官方示例，默认）| append（增量拼接）
        """
        if not segments:
            return {"ok": False, "error": "segments 为空"}
        segments = [str(s) for s in segments if str(s).strip()]
        if not segments:
            return {"ok": False, "error": "segments 无有效内容"}
        n = len(segments)
        stream_msg_id = None
        last = None
        acc = ""   # replace 模式：累积全量正文前缀
        try:
            for i, seg in enumerate(segments):
                input_state = 10 if i == n - 1 else 1
                if input_mode == "replace":
                    acc += seg
                    raw = acc
                else:
                    raw = seg   # append 模式：增量内容
                payload = {
                    "input_mode": input_mode,
                    "input_state": input_state,
                    "index": i,
                    "content_type": content_type,
                    "content_raw": raw,
                    "msg_seq": msg_seq,
                }
                if event_id:
                    payload["event_id"] = event_id
                elif msg_id:
                    payload["msg_id"] = msg_id
                if stream_msg_id:
                    payload["stream_msg_id"] = stream_msg_id
                if is_wakeup:
                    payload["is_wakeup"] = True
                last = await self._request(
                    "POST", f"/v2/users/{openid}/stream_messages", json=payload)
                if i == 0 and isinstance(last, dict):
                    stream_msg_id = last.get("id")
        except Exception as e:
            return {"ok": False, "error": f"{type(e).__name__}: {e}",
                    "stream_msg_id": stream_msg_id}
        return {"ok": True, "result": last, "stream_msg_id": stream_msg_id,
                "segments": n}

    async def send_direct_message(self, guild_id: str, content: str,
                                  msg_id: str = None) -> dict:
        """发送频道私信"""
        payload = {"content": content}
        if msg_id:
            payload["msg_id"] = msg_id
        return await self._request("POST", f"/dms/{guild_id}/messages", json=payload)

    # ─────────────────────────────────────────────
    # 富媒体上传（C2C 图片/视频/音频/文件）
    # ─────────────────────────────────────────────

    async def upload_file(self, openid: str, file_type: int, url: str = None,
                          file_data: str = None, srv_send_msg: bool = False,
                          file_name: str = None, upload_id: str = None) -> dict:
        """上传富媒体文件，获取 file_info（C2C 场景）

        端点：POST /v2/users/{user_openid}/files（50 QPS）
        :param file_type: 1=图片(png/jpg), 2=视频(mp4), 3=语音(silk), 4=文件
        :param url: 媒体资源 URL（与 upload_id 二选一；URL 上传模式）
        :param file_data: base64 编码数据（备用）
        :param srv_send_msg: True=直接发送并占用主动消息频次；False=仅返回 file_info
        :param file_name: 文件名（可选，分片上传合并时建议填写）
        :param upload_id: 分片上传任务 ID，传入后走分片合并路径
        :return: {"file_info": "...", "file_uuid": "...", "ttl": ..., "id"?: "..."}
        """
        payload = {"file_type": file_type, "srv_send_msg": srv_send_msg}
        if url:
            payload["url"] = url
        if file_data:
            payload["file_data"] = file_data
        if file_name:
            payload["file_name"] = file_name
        if upload_id:
            payload["upload_id"] = upload_id
        return await self._request(
            "POST", f"/v2/users/{openid}/files", json=payload
        )

    async def upload_group_file(self, group_openid: str, file_type: int,
                               url: str = None, file_data: str = None,
                               srv_send_msg: bool = False,
                               file_name: str = None,
                               upload_id: str = None) -> dict:
        """上传群富媒体文件，获取 file_info（群场景）

        端点：POST /v2/groups/{group_openid}/files（50 QPS）
        :param file_type: 1=图片(png/jpg), 2=视频(mp4), 3=语音(silk), 4=文件
        :param url: 媒体资源 URL（与 upload_id 二选一；URL 上传模式）
        :param file_data: base64 编码数据（备用）
        :param srv_send_msg: True=直接发送并占用主动消息频次；False=仅返回 file_info
        :param file_name: 文件名（可选，分片上传合并时建议填写）
        :param upload_id: 分片上传任务 ID，传入后走分片合并路径
        :return: {"file_info": "...", "file_uuid": "...", "ttl": ..., "id"?: "..."}
        """
        payload = {"file_type": file_type, "srv_send_msg": srv_send_msg}
        if url:
            payload["url"] = url
        if file_data:
            payload["file_data"] = file_data
        if file_name:
            payload["file_name"] = file_name
        if upload_id:
            payload["upload_id"] = upload_id
        return await self._request(
            "POST", f"/v2/groups/{group_openid}/files", json=payload
        )

    # ─────────────────────────────────────────────
    # 大文件分片上传（单聊 & 群聊，upload_prepare → PUT → part_finish → files 合并）
    # ─────────────────────────────────────────────

    async def upload_prepare(self, target_id: str, file_type: int,
                             file_size: int, file_name: str,
                             md5: str, sha1: str, md5_10m: str,
                             scope: str = "user") -> dict:
        """大文件分片预上传（单聊 / 群聊）

        端点：
          单聊 POST /v2/users/{user_id}/upload_prepare（10 QPS）
          群聊 POST /v2/groups/{group_id}/upload_prepare（10 QPS）
        :param target_id: 用户 OpenID（scope=user）或群 OpenID（scope=group）
        :param file_type: 1=图片, 2=视频, 3=语音, 4=文件
        :param file_size: 文件大小（字节）
        :param file_name: 文件名
        :param md5: 整个文件的 MD5
        :param sha1: 整个文件的 SHA1
        :param md5_10m: 文件前 10002432 字节（约10MB）的 MD5
        :param scope: "user" 或 "group"
        :return: {"upload_id": "...", "block_size": "...",
                  "parts": [{"index":0,"presigned_url":"...","block_size":"..."}],
                  "upload_config": {"concurrency":1,"retry_timeout":300,"retry_delay":1}}
        """
        payload = {
            "file_type": file_type,
            "file_size": str(file_size),
            "file_name": file_name,
            "md5": md5,
            "sha1": sha1,
            "md5_10m": md5_10m,
        }
        target_id = (target_id or "").strip()
        if not target_id or any(ch.isspace() for ch in target_id):
            return {"code": -1, "err_code": -1,
                    "message": "target_id 不能为空或含空格/括号（请传真实 OpenID，勿用 UI 显示串）"}
        if scope == "group":
            path = f"/v2/groups/{target_id}/upload_prepare"
        else:
            path = f"/v2/users/{target_id}/upload_prepare"
        return await self._request("POST", path, json=payload)

    async def upload_part_finish(self, target_id: str, upload_id: str,
                                 part_index: int, block_size: int,
                                 md5: str, scope: str = "user") -> dict:
        """通知服务端某个分片已上传完成

        端点：
          单聊 POST /v2/users/{user_id}/upload_part_finish（10 QPS）
          群聊 POST /v2/groups/{group_id}/upload_part_finish（10 QPS）
        :param target_id: 用户/群 OpenID
        :param upload_id: 预上传返回的 upload_id
        :param part_index: 分片序号（对应 UploadPart.index）
        :param block_size: 该分块的实际大小（字节）
        :param md5: 该分片的 MD5
        :param scope: "user" 或 "group"
        :return: {} （成功无响应体）
        """
        payload = {
            "upload_id": upload_id,
            "part_index": part_index,
            "block_size": str(block_size),
            "md5": md5,
        }
        target_id = (target_id or "").strip()
        if not target_id or any(ch.isspace() for ch in target_id):
            return {"code": -1, "err_code": -1,
                    "message": "target_id 不能为空或含空格/括号（请传真实 OpenID，勿用 UI 显示串）"}
        if scope == "group":
            path = f"/v2/groups/{target_id}/upload_part_finish"
        else:
            path = f"/v2/users/{target_id}/upload_part_finish"
        return await self._request("POST", path, json=payload)

    async def _put_to_cos(self, presigned_url: str,
                          data: bytes, content_type: str = "application/octet-stream",
                          timeout: int = 300) -> dict:
        """PUT 分片数据到腾讯云 COS 预签名 URL

        预签名 URL 不需要 Authorization 头，直接 PUT 二进制数据。
        成功返回 {"ok": True, "status": resp_status}；
        失败返回 {"ok": False, "status": resp_status, "text": "..."}。
        """
        headers = {"Content-Type": content_type}
        try:
            async with aiohttp.ClientSession() as session:
                async with session.put(
                    presigned_url, data=data, headers=headers,
                    timeout=aiohttp.ClientTimeout(total=timeout)
                ) as resp:
                    if resp.status in (200, 204):
                        return {"ok": True, "status": resp.status}
                    text = await resp.text()
                    return {"ok": False, "status": resp.status, "text": text[:300]}
        except Exception as e:
            return {"ok": False, "status": -1, "text": str(e)[:300]}

    async def chunked_upload(self, target_id: str, file_path: str,
                             file_type: int, scope: str = "user",
                             srv_send_msg: bool = False,
                             progress_cb=None) -> dict:
        """大文件分片上传完整流程（4 步自动化）

        1. 计算文件 MD5/SHA1/md5_10m
        2. upload_prepare 获取 upload_id + 预签名 URLs
        3. 逐片 PUT + upload_part_finish
        4. 调用 files 接口合并 → 返回 file_info

        :param target_id: 用户/群 OpenID
        :param file_path: 本地文件路径
        :param file_type: 1=图片, 2=视频, 3=语音, 4=文件
        :param scope: "user" 或 "group"
        :param srv_send_msg: True=上传完直接发送（占主动消息频次）
        :param progress_cb: 可选回调 callback(done, total, message)
        :return: {"file_info": "...", ...} 或 {"error": "...", "code": ...}
        """
        import hashlib, os as _os

        file_name = _os.path.basename(file_path)
        file_size = _os.path.getsize(file_path)

        if progress_cb:
            progress_cb(0, file_size, "计算文件校验值...")

        # 1. 计算校验值
        md5 = hashlib.md5()
        sha1 = hashlib.sha1()
        md5_10m = hashlib.md5()
        _10m = 10002432
        read_total = 0
        with open(file_path, "rb") as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                md5.update(chunk)
                sha1.update(chunk)
                if read_total < _10m:
                    remain = _10m - read_total
                    md5_10m.update(chunk[:remain])
                read_total += len(chunk)

        md5_hex = md5.hexdigest()
        sha1_hex = sha1.hexdigest()
        md5_10m_hex = md5_10m.hexdigest()

        if progress_cb:
            progress_cb(0, file_size, "请求预上传...")

        # 2. 预上传
        prep = await self.upload_prepare(
            target_id, file_type, file_size, file_name,
            md5_hex, sha1_hex, md5_10m_hex, scope=scope
        )
        if not isinstance(prep, dict) or not prep.get("upload_id"):
            # 预上传失败 — 尝试降级到 base64 上传（/files 端点）
            api_code = prep.get("code") or prep.get("err_code") if isinstance(prep, dict) else ""
            api_msg = prep.get("message", prep.get("errmsg", "")) if isinstance(prep, dict) else ""
            logger.warning(f"预上传失败(code={api_code}): {api_msg}，尝试降级 base64 上传...")
            if progress_cb:
                progress_cb(0, file_size, "预上传失败，尝试 base64 上传...")

            # 降级：读取文件 → base64 编码 → POST /files
            import base64
            try:
                with open(file_path, "rb") as f:
                    file_data = base64.b64encode(f.read()).decode()
            except Exception as e:
                return {"error": f"读取文件失败: {e}", "code": api_code, "errmsg": api_msg}

            try:
                if scope == "group":
                    fallback = await self.upload_group_file(
                        target_id, file_type, file_data=file_data,
                        srv_send_msg=srv_send_msg, file_name=file_name,
                    )
                else:
                    fallback = await self.upload_file(
                        target_id, file_type, file_data=file_data,
                        srv_send_msg=srv_send_msg, file_name=file_name,
                    )
                # 检查降级结果
                if isinstance(fallback, dict) and fallback.get("file_info"):
                    logger.info(f"base64 降级上传成功 file_info={fallback['file_info'][:24]}...")
                    if progress_cb:
                        progress_cb(file_size, file_size, "base64 上传成功")
                    return fallback
                # 降级也失败
                fb_code = fallback.get("code") or fallback.get("err_code") if isinstance(fallback, dict) else ""
                fb_msg = fallback.get("message", fallback.get("errmsg", "")) if isinstance(fallback, dict) else ""
                return {
                    "error": "预上传+base64均失败",
                    "code": fb_code or api_code,
                    "errmsg": f"upload_prepare: {api_msg} | files: {fb_msg}",
                    "detail": {"upload_prepare": prep, "files": fallback},
                }
            except Exception as e:
                return {"error": f"降级上传异常: {e}", "code": api_code, "errmsg": api_msg}

        upload_id = prep["upload_id"]
        block_size = int(prep.get("block_size", "5242880"))
        parts = prep.get("parts", [])
        upload_cfg = prep.get("upload_config", {})
        concurrency = int(upload_cfg.get("concurrency", 1))
        retry_delay = float(upload_cfg.get("retry_delay", 1))

        if progress_cb:
            progress_cb(0, file_size, f"开始分片上传（{len(parts)} 片，{block_size//1024}KB/片）")

        # 3. 逐片上传
        with open(file_path, "rb") as f:
            for part in parts:
                idx = part["index"]
                presigned_url = part["presigned_url"]
                part_size = int(part.get("block_size", block_size))
                chunk_data = f.read(part_size)
                actual_size = len(chunk_data)
                chunk_md5 = hashlib.md5(chunk_data).hexdigest()

                put_ok = False
                for _retry in range(3):
                    res = await self._put_to_cos(presigned_url, chunk_data)
                    if res.get("ok"):
                        put_ok = True
                        break
                    await asyncio.sleep(retry_delay)

                if not put_ok:
                    return {"error": f"分片 {idx} PUT 失败",
                            "detail": res.get("text", "")}

                # PUT 后稍等，让服务端处理完转存（实测立即 finish 偶发 500 系统繁忙）
                await asyncio.sleep(0.5)

                # 通知服务端分片完成（瞬时错误 50015014/40093001 自动重试）
                finish_ok = False
                last_err = {}
                for _fr in range(4):
                    fin = await self.upload_part_finish(
                        target_id, upload_id, idx, actual_size,
                        chunk_md5, scope=scope
                    )
                    if not isinstance(fin, dict) or not fin:
                        finish_ok = True  # 成功返回空 {}
                        break
                    _fc = fin.get("code") or fin.get("err_code") or fin.get("errcode")
                    if not _fc:
                        finish_ok = True
                        break
                    last_err = fin
                    if _fc in (50015014, 40093001, 100017, 40023001):
                        await asyncio.sleep(1.5)
                        continue
                    break  # 非瞬时错误，不再重试
                if not finish_ok:
                    return {"error": f"分片 {idx} 确认失败",
                            "detail": last_err}

                done = (idx + 1) * part_size
                if progress_cb:
                    progress_cb(done, file_size,
                                f"分片 {idx+1}/{len(parts)} 完成")

        if progress_cb:
            progress_cb(file_size, file_size, "合并文件...")

        # 4. 合并
        if scope == "group":
            result = await self.upload_group_file(
                target_id, file_type, srv_send_msg=srv_send_msg,
                file_name=file_name, upload_id=upload_id
            )
        else:
            result = await self.upload_file(
                target_id, file_type, srv_send_msg=srv_send_msg,
                file_name=file_name, upload_id=upload_id
            )
        return result

    # ─────────────────────────────────────────────
    # 频道管理
    # ─────────────────────────────────────────────

    async def get_guild(self, guild_id: str) -> dict:
        """获取频道详情"""
        return await self._request("GET", f"/guilds/{guild_id}")

    async def get_channels(self, guild_id: str) -> list:
        """获取子频道列表"""
        return await self._request("GET", f"/guilds/{guild_id}/channels")

    async def get_guild_members(self, guild_id: str, limit: int = 100,
                               after: str = "0") -> list:
        """获取频道成员列表"""
        return await self._request(
            "GET", f"/guilds/{guild_id}/members",
            params={"limit": limit, "after": after}
        )

    async def get_guild_member(self, guild_id: str, user_id: str) -> dict:
        """获取单个频道成员详情

        返回字段示例：
          {
            "user":  {"id": "...", "username": "昵称", "avatar": "..."},
            "role":  "1",            # 1=普通 2=管理员 3=群主
            "joined_at": 1700000000
          }
        失败时返回包含 errcode/errmsg 的结构。
        """
        return await self._request(
            "GET", f"/guilds/{guild_id}/members/{user_id}"
        )

    async def upload_channel_file(self, channel_id: str, file_type: int,
                                  url: str = None,
                                  file_data: str = None) -> dict:
        """上传频道富媒体（频道子频道内文件/图片）

        :param channel_id: 子频道 ID
        :param file_type: 1=图片, 2=视频, 3=音频, 4=文件
        :param url: 资源 URL（与 file_data 二选一）
        :param file_data: base64 编码数据
        """
        payload = {"file_type": file_type, "srv_send_msg": False}
        if url:
            payload["url"] = url
        if file_data:
            payload["file_data"] = file_data
        return await self._request(
            "POST", f"/channels/{channel_id}/files", json=payload
        )

    # ─────────────────────────────────────────────
    # 群管理
    # ─────────────────────────────────────────────

    async def mute_member(self, guild_id: str, user_id: str,
                          mute_seconds: int = 300) -> dict:
        """禁言频道成员"""
        payload = {"mute_seconds": str(mute_seconds)}
        return await self._request(
            "PATCH", f"/guilds/{guild_id}/members/{user_id}/mute", json=payload
        )

    async def unmute_member(self, guild_id: str, user_id: str) -> dict:
        """解除禁言"""
        return await self.mute_member(guild_id, user_id, mute_seconds=0)

    async def kick_member(self, guild_id: str, user_id: str,
                          add_blacklist: bool = False,
                          delete_history_msg_days: int = 0) -> dict:
        """踢出频道成员"""
        payload = {
            "add_blacklist": add_blacklist,
            "delete_history_msg_days": delete_history_msg_days
        }
        return await self._request(
            "DELETE", f"/guilds/{guild_id}/members/{user_id}", json=payload
        )

    async def mute_all(self, guild_id: str, mute_seconds: int = 300) -> dict:
        """全频道禁言"""
        payload = {"mute_seconds": str(mute_seconds)}
        return await self._request("PATCH", f"/guilds/{guild_id}/mute", json=payload)

    # ─────────────────────────────────────────────
    # 频道身份组（角色）管理
    # ─────────────────────────────────────────────
    async def get_guild_roles(self, guild_id: str) -> dict:
        """获取频道身份组列表（含角色 ID / 名称 / 人数）"""
        return await self._request("GET", f"/guilds/{guild_id}/roles")

    async def create_guild_role(self, guild_id: str, name: str,
                                color: int = 0, hoist: bool = False) -> dict:
        """创建频道身份组

        :param color: 颜色值（十进制 RGB），0 = 默认
        :param hoist: 是否在成员列表中单独展示
        """
        payload = {"name": name, "color": color, "hoist": hoist}
        return await self._request(
            "POST", f"/guilds/{guild_id}/roles", json=payload
        )

    async def update_guild_role(self, guild_id: str, role_id: str,
                                name: str = None, color: int = None,
                                hoist: bool = None) -> dict:
        """修改频道身份组

        info 为要修改的字段；filter 指定要修改的字段集合。
        """
        info = {}
        if name is not None:
            info["name"] = name
        if color is not None:
            info["color"] = color
        if hoist is not None:
            info["hoist"] = hoist
        payload = {
            "info": info,
            "filter": {"name": 1, "color": 1, "hoist": 1},
        }
        return await self._request(
            "PATCH", f"/guilds/{guild_id}/roles/{role_id}", json=payload
        )

    async def delete_guild_role(self, guild_id: str, role_id: str) -> dict:
        """删除频道身份组"""
        return await self._request(
            "DELETE", f"/guilds/{guild_id}/roles/{role_id}"
        )

    async def grant_guild_role(self, guild_id: str, user_id: str,
                               role_id: str) -> dict:
        """给频道成员授予身份组"""
        payload = {"role_id": str(role_id)}
        return await self._request(
            "PUT", f"/guilds/{guild_id}/members/{user_id}/roles/{role_id}",
            json=payload
        )

    # ─────────────────────────────────────────────
    # 频道公告
    # ─────────────────────────────────────────────
    async def create_announce(self, guild_id: str, message_id: str,
                              channel_id: str,
                              announces_type: int = 0) -> dict:
        """创建频道公告

        :param message_id: 被公告的消息 ID
        :param channel_id: 消息所在子频道 ID
        :param announces_type: 0 = 普通成员公告, 1 = 欢迎公告
        """
        payload = {
            "message_id": message_id,
            "channel_id": channel_id,
            "announces_type": announces_type,
        }
        return await self._request(
            "POST", f"/guilds/{guild_id}/announces", json=payload
        )

    async def delete_announce(self, guild_id: str, message_id: str) -> dict:
        """删除频道公告（message_id='all' 删除全部）"""
        return await self._request(
            "DELETE", f"/guilds/{guild_id}/announces/{message_id}"
        )

    # ─────────────────────────────────────────────
    # 子频道管理（创建 / 修改 / 删除）—— 仅私域机器人可用
    # ─────────────────────────────────────────────
    async def create_channel(self, guild_id: str, name: str, ctype: int,
                             position: int, sub_type: int = 0,
                             parent_id: str = None,
                             speak_permission: int = 0,
                             private_type: int = 0) -> dict:
        """创建子频道

        :param ctype: 子频道类型 0=文字 2=语音 4=分组 10005=直播 10006=应用 10007=论坛
        :param position: 排序位置（不可与其他子频道重复）
        :param sub_type: 子类型 0=闲聊 1=公告 2=攻略 3=开黑
        """
        payload = {
            "name": name,
            "type": ctype,
            "position": position,
            "sub_type": sub_type,
            "speak_permission": speak_permission,
            "private_type": private_type,
        }
        if parent_id:
            payload["parent_id"] = parent_id
        return await self._request(
            "POST", f"/guilds/{guild_id}/channels", json=payload
        )

    async def update_channel(self, channel_id: str, name: str = None,
                             position: int = None, parent_id: str = None,
                             speak_permission: int = None,
                             private_type: int = None) -> dict:
        """修改子频道（至少一个字段）"""
        payload = {}
        if name is not None:
            payload["name"] = name
        if position is not None:
            payload["position"] = position
        if parent_id is not None:
            payload["parent_id"] = parent_id
        if speak_permission is not None:
            payload["speak_permission"] = speak_permission
        if private_type is not None:
            payload["private_type"] = private_type
        return await self._request(
            "PATCH", f"/channels/{channel_id}", json=payload
        )

    async def delete_channel(self, channel_id: str) -> dict:
        """删除子频道（不可逆）"""
        return await self._request("DELETE", f"/channels/{channel_id}")

    # ─────────────────────────────────────────────
    # 获取 WebSocket 网关地址
    # ─────────────────────────────────────────────

    async def get_gateway(self) -> str:
        """获取 WebSocket 网关地址"""
        data = await self._request("GET", "/gateway")
        return data.get("url", "")

    # ─────────────────────────────────────────────
    # 群成员查询（用于群欢迎/退群时获取昵称、入群时间等）
    # ─────────────────────────────────────────────

    async def get_group_member_info(self, group_openid: str,
                                   member_openid: str) -> dict:
        """获取群成员详情

        返回字段参考（QQ 官方）：
          {
            "member_openid": "...",
            "nickname":      "昵称",      # ★ 群昵称
            "join_time":     1700000000,   # ★ 入群时间（Unix 秒），新成员可能查不到
            "role":          2,            # 2=普通成员 3=管理员 4=群主
            ...
          }
        失败时返回空 dict 或包含 errcode/errmsg 的结构。
        """
        return await self._request(
            "GET", f"/v2/groups/{group_openid}/members/{member_openid}"
        )

    async def list_group_members(self, group_openid: str, limit: int = 100,
                                 start_index: int = 0) -> dict:
        """分页获取群成员列表（仅机器人已加入的群可用）

        返回 { "members": [...], "next": int|None }
        """
        return await self._request(
            "GET", f"/v2/groups/{group_openid}/members",
            params={"limit": limit, "start_index": start_index}
        )

    async def get_group_info(self, group_openid: str) -> dict:
        """获取群基础信息（真实群名 / 成员数 等）

        ⚠️ 官方接口：GET /v2/groups/{group_openid}/info
        ⚠️ 该接口【仅白名单机器人】开放，需向 QQ 平台运营申请，
           无权限调用会返回 {"errcode": 11253, "errmsg": "应用无接口访问权限"}。

        返回字段（官方）：
          {
            "group_openid":     "...",
            "group_name":       "真实群名",     # ★ 用于群欢迎/退群/管理类消息
            "group_finger_memo":"群简介",
            "group_class_text": "群分类",
            "group_tags":       ["阅读","文学"],
            "group_member_num": 256             # 成员数（注意不是 member_count）
          }
        失败时返回包含 errcode/errmsg 的结构。
        """
        return await self._request("GET", f"/v2/groups/{group_openid}/info")

    # ═══════════════════════════════════════════════════
    # 频道论坛（Forum）主动 API
    # 端点依据 QQ 开放平台官方论坛 API 规范：
    #   https://bot.q.qq.com/wiki/develop/api/openapi/forum/
    # ⚠️ 论坛接口需要机器人在 QQ 开放平台开通「论坛管理」权限，
    #    否则返回 errcode 11253 / 40012xxx（应用无接口访问权限）。
    #    如需调整端点，只改下方路径字符串即可。
    # ═══════════════════════════════════════════════════
    def _forum_rich_text(self, text: str) -> str:
        """把内容构造成论坛 rich_text（paragraphs/elems 嵌套结构），序列化为 JSON 字符串。

        🚨 2026-10-09 升级：若 text 本身已是合法的 RichText JSON（含顶层 `paragraphs` 键，
           即调用方已构造好 URLElem 富文本），**原样透传**，绝不二次包裹 —— 否则会把整段 JSON
           当成字面文本塞进单个 TextElem，链接全部丢失。
           仅当 text 不是 RichText JSON 时，才按旧行为包成单个纯文本段落（兼容历史 call site）。
        """
        import json as _json
        s = text or ""
        try:
            parsed = _json.loads(s)
        except Exception:
            parsed = None
        if isinstance(parsed, dict) and isinstance(parsed.get("paragraphs"), list):
            return s  # 已是 RichText JSON ⇒ 透传
        rt = {
            "paragraphs": [
                {"elems": [{"text": {"text": s}}]}
            ]
        }
        return _json.dumps(rt, ensure_ascii=False)

    async def publish_feed(self, channel_id: str, title: str, content: str,
                           fmt: int = 1) -> dict:
        """在论坛子频道发表帖子（新 API v2: PUT /channels/{channel_id}/threads）

        仅私域机器人 + 开通论坛后可用；接口异步，返回 {task_id, create_time}。
        :param fmt: 1=文本(默认) 2=HTML 3=Markdown 4=JSON(RichText)
        """
        body_content = self._forum_rich_text(content) if fmt == 4 else content
        payload = {"title": title, "content": body_content, "format": fmt}
        return await self._request(
            "PUT", f"/channels/{channel_id}/threads", json=payload
        )

    async def get_feed_detail(self, channel_id: str, thread_id: str) -> dict:
        """获取帖子详情（GET /channels/{channel_id}/threads/{thread_id}）"""
        return await self._request(
            "GET", f"/channels/{channel_id}/threads/{thread_id}"
        )

    async def alter_feed(self, channel_id: str, thread_id: str,
                         title: str = None, content: str = None,
                         fmt: int = 1) -> dict:
        """修改帖子（PATCH /channels/{channel_id}/threads/{thread_id}）"""
        payload = {}
        if title is not None:
            payload["title"] = title
        if content is not None:
            payload["content"] = self._forum_rich_text(content) if fmt == 4 else content
        return await self._request(
            "PATCH", f"/channels/{channel_id}/threads/{thread_id}", json=payload
        )

    async def del_feed(self, channel_id: str, thread_id: str) -> dict:
        """删除帖子（DELETE /channels/{channel_id}/threads/{thread_id}，不可逆）"""
        return await self._request(
            "DELETE", f"/channels/{channel_id}/threads/{thread_id}"
        )

    async def get_channel_timeline_feeds(self, channel_id: str,
                                         thread_ids: list = None) -> dict:
        """获取论坛子频道帖子列表（GET /channels/{channel_id}/threads）"""
        params = {}
        if thread_ids:
            params["thread_ids"] = ",".join(thread_ids)
        return await self._request(
            "GET", f"/channels/{channel_id}/threads", params=params
        )

    # 旧 get_guild_feeds（/guilds/{guild_id}/forum/feed 帖子广场）已废弃：
    # 新 API v2 用 GET /channels/{channel_id}/threads 列出子频道帖子，见上。

    async def batch_essence(self, channel_id: str, thread_ids: list,
                            is_essence: bool = True) -> dict:
        """批量精华/取消精华（POST /channels/{channel_id}/threads/essence）

        ⚠️ 该端点在官方新文档未明确列出，按 channel 维度 best-effort；
           若运行时 404 请以开放平台最新文档为准（只改此路径字符串）。
        """
        payload = {
            "thread_ids": thread_ids,
            "is_essence": 1 if is_essence else 0,
        }
        return await self._request(
            "POST", f"/channels/{channel_id}/threads/essence", json=payload
        )

    async def top_feed_action(self, channel_id: str, thread_id: str,
                             is_top: bool = True) -> dict:
        """置顶/取消置顶（POST /channels/{channel_id}/threads/top）

        ⚠️ 官方新文档未明确列出该端点，按 channel 维度 best-effort。
        """
        payload = {
            "thread_id": thread_id,
            "is_top": 1 if is_top else 0,
        }
        return await self._request(
            "POST", f"/channels/{channel_id}/threads/top", json=payload
        )

    async def do_comment(self, channel_id: str, thread_id: str,
                         content: str, fmt: int = 1) -> dict:
        """评论（POST /channels/{channel_id}/threads/{thread_id}/comments）"""
        body = self._forum_rich_text(content) if fmt == 4 else content
        return await self._request(
            "POST",
            f"/channels/{channel_id}/threads/{thread_id}/comments",
            json={"content": body},
        )

    async def get_feed_comments(self, channel_id: str, thread_id: str,
                                from_id: str = "0",
                                comment_num: int = 20) -> dict:
        """评论列表（GET /channels/{channel_id}/threads/{thread_id}/comments）"""
        params = {"from_id": from_id, "comment_num": comment_num}
        return await self._request(
            "GET",
            f"/channels/{channel_id}/threads/{thread_id}/comments",
            params=params
        )

    async def do_reply(self, channel_id: str, thread_id: str,
                       comment_id: str, content: str, fmt: int = 1) -> dict:
        """回复评论（POST /channels/{channel_id}/threads/{thread_id}/comments/{comment_id}/replies）"""
        body = self._forum_rich_text(content) if fmt == 4 else content
        return await self._request(
            "POST",
            f"/channels/{channel_id}/threads/{thread_id}/comments/{comment_id}/replies",
            json={"content": body},
        )

    async def get_next_page_replies(self, channel_id: str, thread_id: str,
                                   comment_id: str, from_id: str = "0",
                                   reply_num: int = 20) -> dict:
        """回复列表（GET /channels/{channel_id}/threads/{thread_id}/comments/{comment_id}/replies）"""
        params = {"from_id": from_id, "reply_num": reply_num}
        return await self._request(
            "GET",
            f"/channels/{channel_id}/threads/{thread_id}/comments/{comment_id}/replies",
            params=params
        )

    # ═══════════════════════════════════════════════════
    # 频道搜索 / 互动 / 进退频道 / 推送
    # 端点依据 QQ 开放平台官方 OpenAPI v2 规范 best-effort。
    # 📌 新 API v2 论坛为 channel 维度：下方「论坛帖子」相关操作
    #    （搜帖 / 点赞 / 喜欢 / 精华推送）均已改为 /channels/{channel_id}/threads/... 路径。
    #    但官方文档仅明确列出 发表/列表/详情/删除/评论，未给出 search/like/prefer/essence
    #    的独立端点，故这些为 best-effort 推断；运行时若返回 404/11253，请以开放平台
    #    最新文档为准，只改下方路径字符串即可。
    # 📌 频道级操作（search_guild_content / join_guild / leave_guild / get_my_join_guild_info）
    #    仍属 guild 维度，保持 /guilds/... 或 /users/@me/guilds/... 路径，符合 v2。
    # ═══════════════════════════════════════════════════

    # ── 搜索（频道级，guild 维度，保持 v2 正确路径）────────
    async def search_guild_content(self, guild_id: str, keyword: str,
                                   page: int = 1, page_size: int = 20) -> dict:
        """按关键词搜索频道内的帖子/作者等内容（guild 维度，best-effort）。

        端点：GET /guilds/{guild_id}/search?keyword=&page=&page_size=
        ⚠️ 此为频道级（guild）操作，不随论坛改为 channel 维度；v2 是否仍提供该端点
           以开放平台最新文档为准。
        """
        params = {"keyword": keyword, "page": page, "page_size": page_size}
        return await self._request(
            "GET", f"/guilds/{guild_id}/search", params=params
        )

    async def search_feed(self, channel_id: str, keyword: str,
                          page: int = 1, page_size: int = 20) -> dict:
        """按关键词搜索论坛子频道内的帖子（新 API v2: channel 维度，best-effort）。

        ⚠️ 官方新文档的论坛接口仅明确列出「帖子列表 GET /channels/{channel_id}/threads」
           （不携带 keyword 过滤），并未提供独立 search 端点。此处按 channel 维度
           best-effort 推断为 GET /channels/{channel_id}/threads/search；若运行时
           404/11253，请以开放平台最新文档为准（只改此路径字符串）。
        参数：keyword, page, page_size（best-effort）
        """
        params = {"keyword": keyword, "page": page, "page_size": page_size}
        return await self._request(
            "GET", f"/channels/{channel_id}/threads/search", params=params
        )

    # ── 互动（点赞 / 喜欢，论坛帖子操作 → channel 维度 best-effort）──
    async def do_like(self, channel_id: str, thread_id: str, comment_id: str,
                      reply_id: str = None, is_like: bool = True) -> dict:
        """对评论或回复点赞/取消点赞（新 API v2: channel 维度，best-effort）。

        ⚠️ 官方新文档，论坛未明确列出「点赞」端点，此处按 channel 维度 best-effort
           推断路径。若运行时 404/11253，请以开放平台最新文档为准。
        :param reply_id: 若为回复点赞则传回复 ID，否则传评论 ID
        body: {"is_like": 1|0}
        """
        base = f"/channels/{channel_id}/threads/{thread_id}/comments/{comment_id}"
        path = f"{base}/replies/{reply_id}/like" if reply_id else f"{base}/like"
        return await self._request(
            "POST", path, json={"is_like": 1 if is_like else 0}
        )

    async def do_feed_prefer(self, channel_id: str, thread_id: str,
                             is_prefer: bool = True) -> dict:
        """对帖子点赞/取消点赞（喜欢，新 API v2: channel 维度，best-effort）。

        ⚠️ 官方新文档论坛接口未明确列出「喜欢/prefer」端点，此处按 channel 维度
           best-effort 推断为 POST /channels/{channel_id}/threads/{thread_id}/prefer；
           若运行时 404/11253，请以开放平台最新文档为准。
        body: {"prefer": 1|0}
        """
        return await self._request(
            "POST", f"/channels/{channel_id}/threads/{thread_id}/prefer",
            json={"prefer": 1 if is_prefer else 0}
        )

    # ── 进退频道 ─────────────────────────────────────────
    async def join_guild(self, guild_id: str) -> dict:
        """机器人加入指定频道。

        端点：POST /users/@me/guilds/{guild_id}
        """
        return await self._request(
            "POST", f"/users/@me/guilds/{guild_id}"
        )

    async def leave_guild(self, guild_id: str) -> dict:
        """机器人退出指定频道。

        端点：DELETE /users/@me/guilds/{guild_id}
        """
        return await self._request(
            "DELETE", f"/users/@me/guilds/{guild_id}"
        )

    async def get_my_join_guild_info(self) -> dict:
        """获取机器人已加入的频道列表。

        端点：GET /users/@me/guilds
        """
        return await self._request("GET", "/users/@me/guilds")

    # ── 推送通知 ─────────────────────────────────────────
    async def push_qq_msg(self, user_id: str, content: str,
                          msg_type: int = 0) -> dict:
        """向指定用户推送一条 QQ 消息通知（主动推送）。

        端点：POST /v2/users/{user_id}/messages
        :param msg_type: 0=文本
        """
        import uuid
        payload = {
            "msg_id": str(uuid.uuid4()),
            "msg_type": msg_type,
            "content": content,
        }
        return await self._request(
            "POST", f"/v2/users/{user_id}/messages", json=payload
        )

    async def push_essence_feed(self, channel_id: str, thread_id: str) -> dict:
        """将帖子设为精华并推送（精华通知，新 API v2: channel 维度，best-effort）。

        ⚠️ 官方新文档未明确列出独立「精华推送」端点；与 batch_essence 共用
           POST /channels/{channel_id}/threads/essence（channel 维度 best-effort）。
        body: {"thread_ids": [...], "is_essence": 1}
        """
        return await self._request(
            "POST", f"/channels/{channel_id}/threads/essence",
            json={"thread_ids": [thread_id], "is_essence": 1}
        )

    async def push_group_normal_dm_msg(self, group_openid: str,
                                       content: str) -> dict:
        """向指定群推送一条普通消息（群场景主动推送）。

        端点：POST /v2/groups/{group_openid}/messages
        """
        import uuid
        payload = {
            "msg_id": str(uuid.uuid4()),
            "msg_type": 0,
            "content": content,
        }
        return await self._request(
            "POST", f"/v2/groups/{group_openid}/messages", json=payload
        )

    # ── 成员管理（guild 维度，v2 best-effort）─────────────────
    # 官方 v2 文档：https://bot.q.qq.com/wiki/develop/api-v2/server-inter/channel/manage/
    # 以下端点按 v2 惯例写，若 404/11253 仅改本类内路径字符串。

    async def get_guild_member_list(self, guild_id: str, limit: int = 100,
                                    after: str = "0",
                                    role_id: str = "") -> dict:
        """获取频道成员列表（支持按角色筛选，v2 guild 维度）。

        端点：GET /guilds/{guild_id}/members
        :param limit: 单次拉取数量上限（1-400，默认 100）
        :param after: 翻页游标，首次传 "0"，下次传上次返回的 next
        :param role_id: 仅返回该身份组成员（可选）
        """
        params = {"limit": limit, "after": after}
        if role_id:
            params["role_id"] = role_id
        return await self._request(
            "GET", f"/guilds/{guild_id}/members", params=params
        )

    async def get_user_info(self, guild_id: str, user_id: str) -> dict:
        """获取频道内指定用户的个人信息（v2 guild 维度）。

        端点：GET /guilds/{guild_id}/members/{user_id}
        """
        return await self._request(
            "GET", f"/guilds/{guild_id}/members/{user_id}"
        )

    async def kick_guild_member(self, guild_id: str, user_id: str) -> dict:
        """将指定用户踢出频道（v2 guild 维度）。

        端点：DELETE /guilds/{guild_id}/members/{user_id}
        """
        return await self._request(
            "DELETE", f"/guilds/{guild_id}/members/{user_id}"
        )

    async def modify_member_shut_up(self, guild_id: str, user_id: str,
                                    duration_seconds: int) -> dict:
        """对指定用户禁言（v2 guild 维度）。

        端点：PATCH /guilds/{guild_id}/members/{user_id}
        body: {"shut_up": duration_seconds}
        :param duration_seconds: 禁言时长（秒），0 表示解除禁言
        """
        return await self._request(
            "PATCH", f"/guilds/{guild_id}/members/{user_id}",
            json={"shut_up": int(duration_seconds)}
        )

    async def create_guild_role_group(self, guild_id: str,
                                      name: str,
                                      color: int = 0,
                                      hoist: int = 0) -> dict:
        """创建频道身份组（v2 guild 维度）。

        端点：POST /guilds/{guild_id}/roles
        body: {"name": "...", "color": 0xRRGGBB, "hoist": 0/1}
        """
        return await self._request(
            "POST", f"/guilds/{guild_id}/roles",
            json={"name": name, "color": color, "hoist": hoist}
        )

    async def modify_guild_role_group(self, guild_id: str, role_id: str,
                                      name: str = None,
                                      color: int = None,
                                      hoist: int = None) -> dict:
        """修改频道身份组的名称等资料（v2 guild 维度）。

        端点：PATCH /guilds/{guild_id}/roles/{role_id}
        body: 仅传有值的字段
        """
        payload = {}
        if name is not None:
            payload["name"] = name
        if color is not None:
            payload["color"] = color
        if hoist is not None:
            payload["hoist"] = hoist
        return await self._request(
            "PATCH", f"/guilds/{guild_id}/roles/{role_id}", json=payload
        )

    async def delete_guild_role_group(self, guild_id: str, role_id: str) -> dict:
        """删除频道身份组（v2 guild 维度）。

        端点：DELETE /guilds/{guild_id}/roles/{role_id}
        """
        return await self._request(
            "DELETE", f"/guilds/{guild_id}/roles/{role_id}"
        )

    async def change_role_member(self, guild_id: str, role_id: str,
                                 user_id: str,
                                 action: str = "add") -> dict:
        """变更频道身份组的成员（v2 guild 维度）。

        端点：POST /guilds/{guild_id}/roles/{role_id}/members
        :param action: "add" 把用户加入身份组；"remove" 从身份组移除
        body: {"user_id": "...", "add"|"remove": 1}
        """
        if action not in ("add", "remove"):
            action = "add"
        return await self._request(
            "POST", f"/guilds/{guild_id}/roles/{role_id}/members",
            json={"user_id": user_id, action: 1}
        )

    async def get_guild_role_groups(self, guild_id: str) -> dict:
        """获取频道身份组列表（v2 guild 维度）。

        端点：GET /guilds/{guild_id}/roles
        """
        return await self._request("GET", f"/guilds/{guild_id}/roles")

    # ─────────────────────────────────────────────
    # 自定义菜单 & 指令面板（v2 全局维度）
    # ─────────────────────────────────────────────

    async def get_custom_menu(self) -> dict:
        """查询全局自定义菜单（展示在 C2C 单聊窗口底部）。

        端点：GET /v2/menu
        """
        return await self._request("GET", "/v2/menu")

    async def set_custom_menu(self, items: list) -> dict:
        """修改全局自定义菜单（覆盖式，传入后覆盖原有完整配置）。

        端点：PUT /v2/menu（限频 5 QPM）
        :param items: 菜单项列表，最多 10 项。每项 type 可选：
            switch（开关）/ send_message（发送消息）/ link（链接跳转，须 https://）/ menu（折叠子菜单）
            子菜单 sub_menu_items 最多 5 个，仅支持 send_message/link
        """
        return await self._request(
            "PUT", "/v2/menu", json={"menu": {"items": items}}
        )

    async def clear_custom_menu(self) -> dict:
        """清空全局自定义菜单（传空 items 覆盖）。"""
        return await self._request(
            "PUT", "/v2/menu", json={"menu": {"items": []}}
        )

    async def edit_interaction(self, interaction_id: str, code: int = 0) -> dict:
        """回应互动事件（按钮点击 / 快捷菜单回调），避免客户端 loading。

        端点：PUT /interactions/{interaction_id}
        仅 type=11（消息按钮）和 type=12（快捷菜单）需要回应。
        请求体：{"code": 0}
        """
        return await self._request(
            "PUT", f"/interactions/{interaction_id}", json={"code": code}
        )

    async def list_panels(self, scope: str, cursor: str = "",
                          limit: int = 50) -> dict:
        """查询指定场景的指令面板列表（按设置时间倒序）。

        端点：GET /v2/panels?scope=...（限频 30 QPM）
        :param scope: 必填，c2c / group / channel / dm
        :param cursor: 分页游标，首次不传；后续传上次响应的 next_cursor
        :return: {"records": [PanelRecord], "next_cursor": "", "is_end": true}
        """
        params = {"scope": scope, "limit": limit}
        if cursor:
            params["cursor"] = cursor
        return await self._request("GET", "/v2/panels", params=params)

    async def create_panel(self, scope: str, panel: dict,
                           target_type: str = "all",
                           user_openids: list = None,
                           group_openids: list = None) -> dict:
        """创建指令面板（最多 20 个面板）。

        端点：POST /v2/panels（限频 10 QPM）
        :param scope: c2c / group / channel / dm（channel、dm 仅支持 target_type=all）
        :param panel: {"items": [{"type": "command"|"link", "name", "desc",
                                  "only_admin": False, "link": "..."}], "remark": "..."}
        """
        payload = {"scope": scope, "target_type": target_type, "panel": panel}
        if user_openids:
            payload["user_openids"] = user_openids
        if group_openids:
            payload["group_openids"] = group_openids
        return await self._request("POST", "/v2/panels", json=payload)

    async def get_panel(self, panel_id: str) -> dict:
        """查询指令面板详情。

        端点：GET /v2/panels/{panel_id}
        """
        return await self._request("GET", f"/v2/panels/{panel_id}")

    async def update_panel(self, panel_id: str, panel: dict) -> dict:
        """修改指令面板内容。

        端点：PUT /v2/panels/{panel_id}
        """
        return await self._request(
            "PUT", f"/v2/panels/{panel_id}", json={"panel": panel}
        )

    async def delete_panel(self, panel_id: str) -> dict:
        """删除指令面板。

        端点：DELETE /v2/panels/{panel_id}
        """
        return await self._request("DELETE", f"/v2/panels/{panel_id}")

    async def update_panel_target(self, panel_id: str,
                                  user_openids: list = None,
                                  group_openids: list = None) -> dict:
        """修改指令面板关联对象（仅 target_type=specific 的 c2c/group 面板）。

        端点：PUT /v2/panels/{panel_id}/target
        """
        payload = {}
        if user_openids is not None:
            payload["user_openids"] = user_openids
        if group_openids is not None:
            payload["group_openids"] = group_openids
        return await self._request(
            "PUT", f"/v2/panels/{panel_id}/target", json=payload
        )

    # ─────────────────────────────────────────────
    # 分享链接（v2_generate_url_link）
    # ─────────────────────────────────────────────

    async def generate_url_link(self, callback_data: str = "",
                               url_link: str = "") -> dict:
        """生成机器人分享链接（邀请用户添加机器人为好友）。

        端点：POST /v2/generate_url_link（限频 50 QPS，实际观察偶发 100017/40023001 频限）
        鉴权：随 _request 自动携带 `Authorization: QQBot {token}`（token_manager 管理）

        业务参数（按官方文档，请求体）：
          - callback_data: 自定义透传参数，最长 32 字符（按 UTF-8 字节计，平台会强制校验）；
                          用户通过该链接添加机器人时，此参数会回传给开发者。
          - url_link:     可选，需要跳转的 URL（部分场景使用）。
        注：官方文档表格把参数名写作 `url_link`，但正文与请求示例均使用
            `callback_data`，存在文档矛盾；本方法两者都支持，仅在传入非空值时才带上。

        响应（实测结构，与文档不一致！）：
            {"retcode": 0, "msg": "success", "data": {"url": "https://bot.q.qq.com/s/xxxx"}}
        文档写的是 {"url_link": "..."}，已在本方法内归一化为统一的 url_link 字段返回：
            {"retcode": 0, ..., "url_link": "https://bot.q.qq.com/s/xxxx"}
        错误码（响应体 retcode / code / err_code）：
          10001 请求参数异常（含 callback_data 超 32 字节） | 10002 请求头异常
          10003 查询机器人信息异常 | 10044 协议头获取 uin 失败（Authorization 错误）
          11004 生成分享 ARK 失败 | 100017/40023001 接口调用超过频率限制
        """
        payload: dict = {}
        if callback_data:
            payload["callback_data"] = str(callback_data)[:32]
        if url_link:
            payload["url_link"] = url_link
        last: dict = {}
        # 频率限制（100017 / err_code 40023001）为瞬时错误，最多重试 2 次（退避 1.5s）
        for _attempt in range(3):
            try:
                res = await self._request(
                    "POST", "/v2/generate_url_link", json=payload
                )
            except Exception as e:  # 网络/超时等异常，标记后由调用方统一处理
                last = {"code": -1, "errmsg": f"请求异常: {e}"}
                break
            last = res if isinstance(res, dict) else {}
            _code = (last.get("code") or last.get("err_code")
                     or last.get("retcode"))
            if _code in (100017, 40023001) and _attempt < 2:
                await asyncio.sleep(1.5)
                continue
            break
        # 归一化响应：官方文档称返回 url_link，但线上实际为 data.url，
        # 这里统一补上 url_link 字段，方便调用方（命令/控制面板）取用。
        if isinstance(last, dict) and not last.get("url_link"):
            _d = last.get("data") if isinstance(last.get("data"), dict) else {}
            _u = _d.get("url") if _d else None
            if _u:
                last = {**last, "url_link": _u}
        return last

    # ─────────────────────────────────────────────
    # 群聊管理（v2 groups 维度）
    # ─────────────────────────────────────────────

    @staticmethod
    def _duration_to_rfc3339(duration_seconds) -> str:
        """把时长秒数转成 RFC3339 绝对时间（GMT+8）。

        :param duration_seconds: int / str，支持「秒数」「0」表示解除禁言
        :return: RFC3339 字符串（如 2026-08-21T12:00:00+08:00）；0 时返回 "" 表示立即解除
        """
        try:
            secs = int(duration_seconds)
        except Exception:
            secs = 0
        if secs <= 0:
            return ""
        # 当前时间 + secs
        from datetime import datetime, timedelta, timezone
        tz = timezone(timedelta(hours=8))
        target = datetime.now(tz) + timedelta(seconds=secs)
        return target.strftime("%Y-%m-%dT%H:%M:%S+08:00")

    async def set_group_member_mute(self, group_openid: str,
                                    member_openid: str,
                                    duration_seconds) -> dict:
        """设置群成员禁言（v2 groups 维度）。

        端点：POST /v2/groups/{group_openid}/restrict_chat_setting
        :param group_openid: 群 OpenID
        :param member_openid: 成员 OpenID
        :param duration_seconds: 禁言时长（秒），0 = 立即解除；最大 30 天（2592000）
        :return: 成功返回 {}，失败含 errcode
        """
        try:
            secs = int(duration_seconds)
        except Exception:
            secs = 0
        if secs <= 0:
            op = "del"
            expire_at = ""
        else:
            op = "add"
            if secs > 2592000:
                secs = 2592000  # 30 天上限
            expire_at = self._duration_to_rfc3339(secs)
        members = [{"op": op, "member_openid": member_openid,
                    "mute_expire_at": expire_at}]
        return await self._request(
            "POST", f"/v2/groups/{group_openid}/restrict_chat_setting",
            json={"members": members}
        )

    async def approve_join_request(self, group_openid: str, member_openid: str,
                                   op: str = "approve",
                                   join_request_id: str = "",
                                   reject_reason: str = "",
                                   add_to_blacklist: bool = False) -> dict:
        """入群申请审批（v2 groups 维度）。

        端点：POST /v2/groups/{group_openid}/approval_join_request/{member_openid}
        :param op: approve / decline
        :param join_request_id: 申请 ID（必填）
        :param reject_reason: op=decline 时可选填拒绝理由
        :param add_to_blacklist: op=decline 时是否同时加入群黑名单
        """
        body = {"op": op}
        if join_request_id:
            body["join_request_id"] = join_request_id
        if op == "decline":
            if reject_reason:
                body["reject_reason"] = reject_reason
            body["add_to_member_blacklist"] = bool(add_to_blacklist)
        return await self._request(
            "POST",
            f"/v2/groups/{group_openid}/approval_join_request/{member_openid}",
            json=body
        )

    async def list_join_approval_strategies(self, cursor: str = "",
                                            limit: int = 20) -> dict:
        """查询入群自动审批策略列表（v2 groups 维度，最多 20 个策略）。

        端点：GET /v2/groups/join_approval_strategy
        :return: {"strategies": [...], "next_cursor": "...", "is_end": true}
        """
        params = {"limit": limit}
        if cursor:
            params["cursor"] = cursor
        return await self._request(
            "GET", "/v2/groups/join_approval_strategy", params=params
        )

    async def create_join_approval_strategy(self, group_openids: list = None,
                                            group_ids: list = None,
                                            is_enable: str = "on",
                                            expire_at: str = "",
                                            remark: str = "") -> dict:
        """创建入群自动审批策略。

        端点：POST /v2/groups/join_approval_strategy
        :param group_openids: 群 openid 列表（最多 100 个）；与 group_ids 互斥
        :param group_ids: QQ 群号列表（uint64，最多 100 个）
        :param is_enable: on / off
        :param expire_at: RFC3339 过期时间；空 = 默认一年
        :param remark: 备注，最多 255 个汉字
        """
        if not group_openids and not group_ids:
            raise ValueError("group_openids 与 group_ids 必须二选一")
        body = {"is_enable": is_enable}
        if group_openids:
            body["group_openids"] = group_openids
        if group_ids:
            body["group_ids"] = group_ids
        if expire_at:
            body["expire_at"] = expire_at
        if remark:
            body["remark"] = remark
        return await self._request(
            "POST", "/v2/groups/join_approval_strategy", json=body
        )

    async def update_join_approval_strategy(self, strategy_id: str,
                                            is_enable: str = "",
                                            expire_at: str = "",
                                            group_action: dict = None,
                                            remark: str = "") -> dict:
        """修改入群自动审批策略。

        端点：PATCH /v2/groups/join_approval_strategy/{strategy_id}
        :param is_enable: on / off（留空不改）
        :param expire_at: RFC3339（留空不改）
        :param group_action: {"op": "add"/"del",
                              "group_openids": [...] 或 "group_ids": [...]}
        :param remark: 备注（留空不改）
        """
        body = {}
        if is_enable:
            body["is_enable"] = is_enable
        if expire_at:
            body["expire_at"] = expire_at
        if group_action:
            body["group_action"] = group_action
        if remark:
            body["remark"] = remark
        return await self._request(
            "PATCH", f"/v2/groups/join_approval_strategy/{strategy_id}",
            json=body
        )

    async def delete_join_approval_strategy(self, strategy_id: str) -> dict:
        """删除入群自动审批策略。

        端点：DELETE /v2/groups/join_approval_strategy/{strategy_id}
        """
        return await self._request(
            "DELETE", f"/v2/groups/join_approval_strategy/{strategy_id}"
        )

    async def update_join_approval_whitelist(self, strategy_id: str,
                                              op: str = "add",
                                              whitelist_users: list = None) -> dict:
        """批量新增/删除入群自动审批策略的白名单号码（单次最多 10000 个）。

        端点：POST /v2/groups/join_approval_strategy/{strategy_id}/whitelist_users
        :param op: add / del
        :param whitelist_users: QQ 号列表（字符串数组，避免 JS 精度问题）
        """
        if op not in ("add", "del"):
            op = "add"
        if not whitelist_users:
            raise ValueError("whitelist_users 不能为空")
        return await self._request(
            "POST",
            f"/v2/groups/join_approval_strategy/{strategy_id}/whitelist_users",
            json={"op": op, "whitelist_users": whitelist_users}
        )

    async def get_bot_group_status(self, group_openid: str) -> dict:
        """获取机器人在指定群内的状态。

        端点：GET /v2/groups/{group_openid}/bot_status
        """
        return await self._request(
            "GET", f"/v2/groups/{group_openid}/bot_status"
        )

    async def list_group_join_requests(self, group_openid: str) -> dict:
        """拉取入群申请列表。

        端点：GET /v2/groups/{group_openid}/join_requests
        """
        return await self._request(
            "GET", f"/v2/groups/{group_openid}/join_requests"
        )

    async def get_group_mute_status(self, group_openid: str) -> dict:
        """查询群禁言状态（是否全员禁言）。

        端点：GET /v2/groups/{group_openid}/restrict_chat_setting
        """
        return await self._request(
            "GET", f"/v2/groups/{group_openid}/restrict_chat_setting"
        )


# 全局 API 客户端
bot_api = BotAPI()
