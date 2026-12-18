# 把「方法名」当成「参数形状」，误判三轮

**记录时间**：2026-12-10（v0.10.30~0.10.34，真机）

## 症状

真机用例连续三轮失败，每轮错误信息都不同，且都指向实现缺陷：

| 轮次 | 报错 | 我的判断 |
| --- | --- | --- |
| 1 | `前置：应有一只 ticking` | ticking 生成逻辑坏了 |
| 2 | `needs to dismount passengers before teleporting to a different dimension!` | 解体没生效 |
| 3 | `逻辑身份格式非法：undefined` | 身份系统有 bug |

实际三轮都是同一个根因：**用例传的参数形状不对**。

## 影响范围

任何「管理器暴露的便捷方法」被用例或 UI 调用时。本项目里 `checkPosition(record)`、`stateOf(record)`、`inspect(record)`、`heartbeat()` 都收 **record 对象**，而 `destroy(id)`、`kill(id)`、`bringOffline(id)` 收 **字符串 id**。两种形状混在同一批方法里。

## 误判过程

第 3 轮的报错最有误导性：`逻辑身份格式非法：undefined` 出自 `identity.js` 的 `idTagOf`，看起来是身份生成逻辑的问题。实际调用链是：

```
manager.checkPosition(id)          // 传了字符串
  → const id = record.fakePlayerId // record 是字符串，取属性得 undefined
    → idTagOf(undefined)           // 抛错
```

报错位置离误用点隔了三层，且错误信息里没有任何「你传错了什么」的线索。

## 真因

**方法名没有暴露参数形状**。`checkPosition` 读起来像「检查某个位置的假人」，传 id 很自然；但它实际签名是 `checkPosition(record, options)`，因为它要读 `record` 上的多个字段。

前两轮的错误同理：

- 第 1 轮：`heartbeat()` 内部用 `filterTestRecords` 排除测试假人，ticking 补建挂在心跳遍历里 → 测试假人的 ticking 永远不生成
- 第 2 轮：用例直接 `entity.teleport()` 跨维度，而合体状态的实体必须先在**引擎层面**没有乘客

## 修复

1. 用例改为 `manager.checkPosition(manager.registry.get(id))`，并断言 record 存在
2. 心跳遍历改为全部记录（`filterTestRecords` 已删除）
3. 用例跨维度前手动 `ejectRiders()` 并等待

## 教训

**调用一个方法前，先看它的参数名而不是方法名**。方法名描述意图，参数名描述形状——`checkPosition(record)` 的参数名 `record` 已经说明了要传什么，我读的却是方法名。

**连续两轮报错位置不同、但都指向「不该坏的东西」时，先怀疑调用方**。三轮里我每轮都去改实现，没有一轮先核对「我传进去的东西对不对」。判据：如果错误信息里出现了 `undefined`、`NaN`、`[object Object]` 这类值，先查传参，不要查被调用的函数。

**诊断要打印「传进去的值」而不是「函数内部的状态」**。第 2 轮我在解体函数里加了一堆日志，全部显示正常——因为解体函数收到的参数是对的，错的是它的调用方。
