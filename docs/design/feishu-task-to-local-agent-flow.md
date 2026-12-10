# 飞书任务到本机 Agent 执行流程

这是拟接入的任务入口。同事在指定飞书群里 **@ 你的个人账号**，提交任务单或指定模板的任务卡。Bridge 通过你授权的飞书账号定时查找消息，符合项目规则的任务进入本机 Agent。

## 执行流程图

```mermaid
flowchart TB
    config["所有者预先配置<br/>授权飞书账号 · 选择群 · 绑定项目与白名单"]
    message["同事在飞书群发消息<br/>真实 @你 + 任务单或指定模板任务卡"]

    subgraph bridge["本机 Feishu Bridge"]
        direction TB
        search["定时用用户凭证搜索候选消息<br/>指定群 · 时间范围 · @你"]
        read{"本轮能读取原始消息<br/>并核验提交人身份？"}
        diag["记录授权或读取异常<br/>在管理端显示原因"]
        mention{"消息来自指定群<br/>并且真实 @你？"}
        format{"任务格式有效？<br/>项目号 · 平台 · 更新点"}
        access{"项目与平台已配置<br/>且提交人在项目白名单？"}
        ignore["静默忽略"]
        map["按项目号加载本机配置<br/>项目目录 · Agent · 执行权限"]
        claim{"按消息 ID 原子登记任务"}
        automatic{"该项目已开启<br/>自动执行？"}
        review["进入待确认列表<br/>由所有者确认"]
        queue["进入任务队列<br/>取得执行名额后复核权限"]
        result["汇总进度并记录终态<br/>完成、失败或中止"]

        search --> read
        read -->|"否"| diag
        read -->|"是"| mention
        mention -->|"否"| ignore
        mention -->|"是"| format
        format -->|"否"| ignore
        format -->|"是"| access
        access -->|"否"| ignore
        access -->|"是"| map
        map --> claim
        claim -->|"重复消息"| ignore
        claim -->|"登记成功"| automatic
        automatic -->|"是"| queue
        automatic -->|"否"| review
        review -->|"所有者确认"| queue
    end

    agent["本机 Codex、Claude 或 Harness<br/>按项目目录和权限执行"]
    private["飞书机器人私聊所有者<br/>发送进度和执行结果"]

    config --> search
    message -->|"在下一轮查询中匹配"| search
    queue -->|"权限仍有效"| agent
    queue -->|"授权已撤销"| result
    agent -->|"返回进度与终态"| result
    result --> private
```

## 一条任务如何进入本机

同事在飞书里实际 @ 你，然后发这份任务单。字段名称固定，更新点可以自由填写。

```text
@你的飞书账号
【任务单】
项目号：P-1024
平台：Web
更新点：
1. 在机器人管理页显示默认 Agent 的模型名称
2. 在初始化状态里补充长连接状态
验收标准：打开机器人管理页可以看到以上两项
```

假设 `P-1024` 绑定了一个本地项目、允许 `Web` 平台，并且该群和发送人满足授权规则。开启自动执行后，Bridge 搜到这条消息即可按项目配置排队启动对应的 Agent。关闭自动执行时，由你在待确认列表发起执行。

## 规则如何落实

- **读取与执行使用各自的权限。** 用户凭证用于搜索你有权查看的消息。是否执行由实际发送人、来源群、项目白名单和自动执行设置共同决定。搜索命中后仍要成功获取正文及真实 @ 信息。机器人未入群时，先以目标群的实际读取结果确认可用性。[飞书消息搜索](https://open.feishu.cn/document/server-docs/search-v2/suite-search/create) · [飞书 CLI 搜索与批量读取](https://github.com/larksuite/cli/blob/main/skills/lark-im/references/lark-im-messages-search.md)
- **文本和任务卡共用字段校验。** 文本要求实际 @ 信息、`【任务单】` 标记及项目号、平台、更新点，以实际发消息的人做权限校验。验收标准可选。卡片使用事先认可的模板，并核验来源及实际提交人。
- **项目配置决定执行范围。** `项目号` 对应预先绑定的工作目录、Agent 和执行权限。队列启动前复核当前授权，随后交给现有 Agent 编排和适配层。运行状态由 Bridge 保存，飞书机器人把结果发给所有者。[项目配置](../../src/project/registry.ts) · [权限规则](../../src/config/schema.ts) · [Agent 接口](../../src/agent/types.ts)
- **查询可重试，任务保持唯一。** 每轮按时间范围分页，保存已完整处理的时间位置。重叠查询窗口用于补回延迟入索引的消息，按同一授权账号下的消息 ID 持久化去重，重复扫描仍对应同一条任务记录。

[查看现有系统架构](feishu-bridge-system-overview.md)
