---
name: meeting-actions
description: 把会议转写/笔记整理为决策、行动项、待定问题与跟进邮件，行动项包含负责人、截止时间与验收标准。
license: internal
allowed-tools:
  - workspace_write
  - run_skill_script
  - attachment_list
  - attachment_read
  - attachment_search
metadata:
  version: '1.1.1'
  display-name: 会议纪要与行动项
  category: 效率
  icon: users
  bind-to: 通用助手,文档工程师
---

# 会议纪要与行动项

## 何时使用

当用户提供会议录音转写、聊天记录、手写笔记，或要求整理会议纪要、决策、行动项、跟进邮件时使用。典型触发：
- “把这段会议记录整理成纪要和待办”
- “提取决策、负责人和截止时间”
- “写一封会后跟进邮件”

## 工作流

## 长转写 / 长文档

附件超过约 12,000 字符时，不要要求用户手工分段，也不要只读开头或结尾：

1. 调用 `attachment_list` 获取附件 ID 与字符数。
2. 用 `attachment_read` 从 `offset=0` 开始，每次读取 8,000-12,000 字符，直到返回“已到文件末尾”。
3. 每段先记录：议题、结论、争议、行动项、负责人、截止时间、待定问题；不要边读边输出全文。
4. 用 `attachment_search` 检索“决定/行动项/负责人/截止/下周/后续”等词，补漏。
5. 全部读完后按标准会议纪要结构合并、去重；无法确认的负责人或日期写“待确认”，禁止编造。读到“已到文件末尾”后立即生成纪要，禁止从头重复读取。



1. **识别会议类型**：决策会、周会、客户会、复盘会、评审会；不同类型输出重点不同。
2. **区分信息层级**：事实/讨论 → 决策 → 行动项 → 待定问题。不要把讨论中的想法写成已决定。
3. **提取行动项**：直接从已读分段抽取负责人、动作、日期；不要调用 `extract_actions.py`，它需要单独传入输入文件，容易空跑失败。
   - 工具：run_skill_script；script：scripts/extract_actions.py；inputText 传入转写文本
4. **补全行动项质量**：每项必须有“动词 + 对象 + 负责人 + 截止时间 + 验收标准”；缺失的标记【待确认】。
5. **输出纪要**：按 references/meeting-template.md 组织；决策与行动项放最前面。
6. **跟进邮件**：按 references/follow-up-email.md 生成简短邮件，突出决策、待办和需要确认的问题。

## 输出规范

- 开头给“会议结论摘要”3-5 条。
- 决策用“已决定：……”句式；未决定写“待定：……”。
- 行动项用表格，包含负责人/截止时间/状态/依赖。
- 保留关键分歧和未解决问题，不要假装达成一致。
- 引用原话时标注说话人；不确定的姓名写“待确认”。

## 质量门槛

- 行动项没有负责人或截止时间 → 标【待确认】而不是编造。
- 决策必须有明确拍板人；否则是“倾向”不是“决定”。
- 不泄露会议中明确要求保密的信息。
- 日期使用绝对日期，避免“下周三”歧义。

## 包内资源

- references/meeting-template.md：纪要结构与写法
- references/follow-up-email.md：会后跟进邮件模板
- references/action-quality.md：行动项质量规则
- scripts/extract_actions.py：启发式抽取行动项
- assets/meeting-notes-template.md：可填充纪要模板
- assets/action-tracker.csv：行动项跟踪表
