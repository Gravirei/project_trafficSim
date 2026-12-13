# Glossary

The words the console uses, and the word each language uses for them. Follow
this table everywhere; where a term says **review**, a native speaker should
check it before it ships.

| Term             | en               | ja                   | zh           | ko                  | Source                             |
| ---------------- | ---------------- | -------------------- | ------------ | ------------------- | ---------------------------------- |
| Junction         | Junction         | 交差点               | 路口         | 교차로              | `dashboard.colJunction`            |
| Approach         | Approach         | 流入                 | 进口         | 유입                | `desk.approaches`                  |
| Phase            | Phase            | 現示                 | 相位         | 현시                | `desk.phase`                       |
| Queue            | Queue            | 待ち行列             | 排队         | 대기행렬            | `desk.queueDepth`                  |
| Wait             | Wait             | 待ち時間             | 等待         | 대기                | `desk.avgWait`                     |
| Green wave       | Green wave       | グリーンウェーブ     | 绿波         | 그린 웨이브         | **review**                         |
| Alert            | Alert            | アラート             | 告警         | 알림                | `nav.alerts`                       |
| Open (alert)     | Open             | 未対応               | 未处理       | 미처리              | `alerts.open`                      |
| Acknowledge      | Acknowledge      | 確認                 | 确认         | 확인                | `alerts.acknowledge`               |
| Suggestion       | Suggestion       | 提案                 | 建议         | 제안                | **review**                         |
| Incident         | Incident         | インシデント         | 事件         | 장애                | **review**                         |
| Agent inbox      | Agent inbox      | エージェント受信箱   | 智能体收件箱 | 에이전트 받은편지함 | `nav.agentInbox`                   |
| Maintainer       | Maintainer       | 保守担当             | 维护人员     | 담당자              | `nav.maintainers`                  |
| Zone             | Zone             | ゾーン               | 区域         | 구역                | `nav.zones`                        |
| Primary          | Primary          | プライマリ           | 主责         | 주담당              | **review**                         |
| Backup           | Backup           | バックアップ         | 备份         | 보조                | **review**                         |
| On shift         | On shift         | 勤務中               | 值班中       | 근무 중             | **review**                         |
| Off shift        | Off shift        | 勤務外               | 非值班       | 근무 외             | **review**                         |
| On leave         | On leave         | 休暇                 | 休假         | 휴가                | **review**                         |
| Invited          | Invited          | 招待済み             | 已邀请       | 초대됨              | **review**                         |
| Suspended        | Suspended        | 停止中               | 已停用       | 정지됨              | **review**                         |
| Adaptive mode    | Adaptive         | 適応                 | 自适应       | 적응형              | `desk.mode.actuated`               |
| Fixed mode       | Fixed            | 定周期               | 定时         | 정주기              | `desk.mode.fixed`                  |
| Manual mode      | Manual           | 手動                 | 手动         | 수동                | `desk.mode.manual`                 |
| AI mode          | AI               | AI                   | AI           | AI                  | `desk.mode.ai`                     |
| Approve          | Approve          | 承認                 | 批准         | 승인                | **review**                         |
| Reject           | Reject           | 却下                 | 拒绝         | 거부                | **review**                         |
| Snooze           | Snooze           | スヌーズ             | 稍后处理     | 보류                | **review**                         |
| One click        | One click        | ワンクリック         | 一键         | 원클릭              | **review**                         |
| Type to confirm  | Type to confirm  | 入力して確認         | 输入确认     | 입력 확인           | **review**                         |
| Read only        | Read only        | 閲覧のみ             | 仅查看       | 읽기 전용           | `common.viewOnly` says "View only" |
| Not allowed      | Not allowed      | 許可なし             | 不允许       | 허용되지 않음       | **review**                         |
| Cabinet          | Cabinet          | キャビネット         | 机柜         | 제어함              | `dashboard.colCabinet`             |
| Comms            | Comms            | 通信                 | 通信         | 통신                | `dashboard.colComms`               |
| Power            | Power            | 電源                 | 电源         | 전원                | `dashboard.colPower`               |
| Firmware         | Firmware         | ファームウェア       | 固件         | 펌웨어              | `dashboard.colFirmware`            |
| Detectors        | Detectors        | 感知器               | 检测器       | 검지기              | `desk.overlayDetectors`            |
| Limit            | Limit            | 上限                 | 上限         | 한도                | `timing.fieldShort.maxLimit`       |
| Adaptive range   | Adaptive range   | 適応の範囲           | 自适应范围   | 적응형 범위         | `timing.plan.colRange`             |
| Fixed green      | Fixed green      | 固定の青時間         | 固定绿灯时长 | 고정 녹색 시간      | `timing.plan.colGreen`             |
| Load             | Load             | 負荷                 | 负荷         | 부하                | `timing.plan.colLoad`              |
| All-red          | All-red          | 全赤                 | 全红         | 전적색              | `timing.plan.yellowAllred`         |
| Timing plans     | Timing plans     | タイミング計画       | 配时方案     | 타이밍 계획         | `nav.timingPlans`                  |
| Needs attention  | Needs attention  | 要確認               | 需要关注     | 확인 필요           | `timing.list.needsAttention`       |
| Cycle            | Cycle            | サイクル             | 周期         | 주기                | `timing.list.cycle`                |
| Est. wait        | Est. wait        | 推定待ち             | 预计等待     | 예상 대기           | `timing.list.estWait`              |
| Near capacity    | Near capacity    | 容量間近             | 接近通行能力 | 용량 근접           | `timing.list.flagNear`             |
| Over capacity    | Over capacity    | 容量超過             | 超出通行能力 | 용량 초과           | `timing.list.flagOver`             |
| Discard          | Discard          | 破棄                 | 放弃         | 버리기              | `timing.page.discard`              |
| Open timing plan | Open timing plan | タイミング計画を開く | 打开配时方案 | 타이밍 계획 열기    | `inbox.action.openTiming`          |

| Compass N | N | 北 | 北 | 북 | `junction.compass.N` |
| Compass NE | NE | 北東 | 东北 | 북동 | `junction.compass.NE` |
| Compass E | E | 東 | 东 | 동 | `junction.compass.E` |
| Compass SE | SE | 南東 | 东南 | 남동 | `junction.compass.SE` |
| Compass S | S | 南 | 南 | 남 | `junction.compass.S` |
| Compass SW | SW | 南西 | 西南 | 남서 | `junction.compass.SW` |
| Compass W | W | 西 | 西 | 서 | `junction.compass.W` |
| Compass NW | NW | 北西 | 西北 | 북서 | `junction.compass.NW` |
| All movements | all movements | 全方向 | 全部方向 | 전 방향 | `junction.phase.movement.all` |
| Through + left | through + left | 直進+左折 | 直行+左转 | 직진+좌회전 | `junction.phase.movement.throughLeft` |
| Right turn | right turn | 右折 | 右转 | 우회전 | `junction.phase.movement.right` |

## Rules that go with it

- Proper names stay as they are: junction and road names, people's names and
  usernames, junction codes (T04) and model ids.
- Numbers, dates and times go through next-intl's formatter with
  `timeZone: 'Asia/Dhaka'`.
- Counts use ICU plurals, never `count + ' alerts'`.
- The backend sends message keys with parameters, never sentences.
