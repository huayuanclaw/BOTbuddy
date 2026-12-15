# bot_config · community_config 配置示例

同城本地生活模块（天气 / 定位 / 导航 / 快递）依赖第三方 API Key。
这些 Key **不写在代码里**，而是由云端 Webhook 在运行时从 `bot_config` 集合中读取
`type=community_config` 的文档。缺失时机器人会返回「未配置」友好提示，而不是报错。

## 在哪里配置

1. 打开 **CloudBase 控制台 → 数据库**
2. 选择集合 **`bot_config`**
3. 新建一条记录，字段如下（复制下面 JSON 即可，`_id` 留空由平台自动生成）：

```json
{
  "type": "community_config",
  "amap_key": "你的高德Web服务Key",
  "kuaidi100_key": "你的快递100key",
  "kuaidi100_customer": "你的快递100customer",
  "_updateTime": "2026-08-29T00:00:00.000Z"
}
```

## 各字段说明

| 字段 | 必填 | 用途 | 申请地址 |
|------|------|------|----------|
| `type` | ✅ | 固定值 `community_config`，Webhook 据此定位配置 | — |
| `amap_key` | 天气/定位/导航必填 | 高德开放平台「Web 服务」类型 Key | https://lbs.amap.com/api/webservice/guide/api/weatherinfo |
| `kuaidi100_key` | 快递必填 | 快递100 实时查询 key | https://api.kuaidi100.com/ |
| `kuaidi100_customer` | 快递必填 | 快递100 的 customer 授权码（与 key 成对） | 同上加授权 |

> 注意：`amap_key` 用的是**服务端 Web 服务 Key**（不是 JS API 的 Key，也不需要安全密钥），
> 否则在云函数里调用会被高德拒绝。

## 对应的机器人命令

配置完成后，以下命令在群里 / 频道里即可正常返回真实数据：

- `同城天气 城市名` → 高德 weatherInfo（实时天气 + 预报）
- `同城定位 地址` → 高德地理编码（经纬度）
- `同城导航 关键词 [城市]` → 高德 POI 搜索（便民 / 外卖 / 公交 / 驾车 / 步行）
- `同城快递 [公司] 单号` → 快递100 实时轨迹（单号可自动识别快递公司）

未配置时这些命令会提示「未配置」，不影响其它模块（花园 / 游戏 / 群管 / 频道 / 面板）使用。

## 更新 Key

直接改 `bot_config` 里这条记录的对应字段即可，Webhook 下次调用实时读取，无需重新部署。
