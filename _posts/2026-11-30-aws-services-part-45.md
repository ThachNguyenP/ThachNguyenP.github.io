---
layout: post
title:  "374. AWS cho backend developer (Bài 45: SNS và EventBridge: fan-out, filter policy, event bus, rule, input transformer và EventBridge Scheduler)."
date:   2026-11-30 15:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SNS, EventBridge, SQS, Serverless, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 45
---
Ở Bài 44, API gửi message "có todo mới" vào đúng một hàng đợi, và đúng một worker xử lý nó. Rồi yêu cầu mới xuất hiện: ngoài gửi email, ta muốn ghi lại mọi todo vào một hệ thống thống kê, và báo cho đội hỗ trợ khi có việc gấp. Nếu API phải tự gửi vào ba hàng đợi, mỗi tính năng mới lại kéo theo một lần sửa API. Cách tốt hơn là **publish/subscribe**: API chỉ thông báo "có todo mới" một lần, và bên nào quan tâm thì tự đăng ký nhận.

AWS có hai dịch vụ chính cho việc này. **Amazon SNS** phát một message tới nhiều subscriber cùng lúc. **Amazon EventBridge** nhận sự kiện từ ứng dụng của bạn, từ các dịch vụ AWS và từ phần mềm SaaS, rồi định tuyến chúng theo rule. Bài này dùng cả hai để phát sự kiện tới nhiều hàng đợi, lọc sự kiện, đổi dạng sự kiện, và dùng **EventBridge Scheduler** để chạy việc theo lịch.

> **Trong bài này**
> - **Bạn sẽ làm được:** phân biệt SQS, SNS, EventBridge; tạo topic SNS và subscription SQS, đọc message có và không có raw delivery, dùng filter policy; tạo event bus, rule với event pattern và input transformer, kiểm tra pattern bằng CLI; tạo schedule một lần và lặp lại bằng EventBridge Scheduler; viết queue policy chỉ cho phép đúng nguồn gửi.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** gần như 0: SNS 0,50 USD mỗi triệu lần publish (giao tới SQS miễn phí), EventBridge 1 USD mỗi triệu sự kiện tự gửi, Scheduler có 14 triệu lần chạy miễn phí mỗi tháng.
> - **Cần có:** hàng đợi `todo-email` và worker `todo-mailer` của Bài 44.
> - **Đề thi SAA-C03:** đề hay hỏi: fan-out SNS tới nhiều SQS, filter policy, SNS FIFO, EventBridge rule phản ứng với sự kiện của dịch vụ AWS, chạy việc theo lịch, chọn giữa SNS, SQS, EventBridge, cross-account event bus.

> **Thuật ngữ trong bài**
> - **Topic**: "kênh" của SNS. Publisher gửi message vào topic, SNS giao một bản cho mỗi subscription.
> - **Subscription**: một đích nhận message của topic: hàng đợi SQS, Lambda, HTTP endpoint, email, SMS, Firehose.
> - **Fan-out**: một message được giao tới nhiều đích cùng lúc.
> - **Event bus**: nơi nhận sự kiện của EventBridge. Mỗi tài khoản có sẵn `default` bus nhận sự kiện của các dịch vụ AWS; có thể tạo thêm custom bus.
> - **Rule, event pattern**: rule gắn với một bus, chọn các sự kiện khớp event pattern và gửi chúng tới tối đa 5 target.
> - **Input transformer**: đổi sự kiện thành dạng khác trước khi gửi tới target.

#### 1. SQS, SNS hay EventBridge

| | SQS | SNS | EventBridge |
|---|---|---|---|
| Mô hình | Hàng đợi: một message cho một consumer | Pub/sub: một message cho mọi subscriber | Event bus: sự kiện được định tuyến theo rule |
| Message có được giữ lại không | Có, tới 14 ngày, consumer tự kéo về | Không, đẩy ngay tới subscriber (có retry) | Không, đẩy ngay tới target (có retry, có archive để replay) |
| Lọc | Không | Filter policy theo attribute hoặc nội dung | Event pattern giàu hơn: prefix, số, tồn tại, `$or`, `anything-but`... |
| Nguồn sự kiện | Ứng dụng của bạn | Ứng dụng của bạn, một số dịch vụ AWS (CloudWatch alarm, S3...) | Ứng dụng, hơn 200 dịch vụ AWS, SaaS (Zendesk, Datadog...) |
| Throughput | Gần như không giới hạn | Rất cao | Hạn mức `PutEvents` theo Region (hàng nghìn tới hàng chục nghìn mỗi giây) |
| Độ trễ | Phụ thuộc consumer | Thấp | Thấp, thường cao hơn SNS một chút |

Thường dùng kết hợp: SNS hoặc EventBridge để phát sự kiện, mỗi bên nhận có **một hàng đợi SQS riêng** để giữ message và tự xử lý theo tốc độ của mình. Nếu một bên nhận chết vài giờ, message của nó vẫn nằm chờ trong hàng đợi của nó, các bên khác không bị ảnh hưởng.

#### 2. SNS: một message, nhiều hàng đợi

##### 2.1. Topic và subscription

Stack mới `infra/events` tạo topic `todo-created` với ba subscription: hàng đợi `todo-email` của Bài 44, và hai hàng đợi mới để quan sát: `todo-inbox` nhận mọi thứ, `todo-urgent` chỉ nhận việc gấp.

```hcl
resource "aws_sns_topic" "todo" {
  name = "todo-created"
}

# Hàng đợi email nhận đúng nội dung đã publish (raw), để worker của Bài 44 đọc được như cũ
resource "aws_sns_topic_subscription" "email" {
  topic_arn            = aws_sns_topic.todo.arn
  protocol             = "sqs"
  endpoint             = data.aws_sqs_queue.email.arn
  raw_message_delivery = true
}

# Inbox nhận cả "phong bì" JSON của SNS, để xem SNS thêm những gì
resource "aws_sns_topic_subscription" "inbox" {
  topic_arn = aws_sns_topic.todo.arn
  protocol  = "sqs"
  endpoint  = aws_sqs_queue.inbox.arn
}

# Urgent chỉ nhận message có attribute priority = high
resource "aws_sns_topic_subscription" "urgent" {
  topic_arn            = aws_sns_topic.todo.arn
  protocol             = "sqs"
  endpoint             = aws_sqs_queue.urgent.arn
  raw_message_delivery = true
  filter_policy        = jsonencode({ priority = ["high"] })
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `protocol` | Loại đích: `sqs`, `lambda`, `https`, `email`, `sms`, `firehose`, ứng dụng di động | `sqs` | Cần gọi webhook của bên ngoài: `https` |
| `raw_message_delivery` | Giao nguyên nội dung đã publish, không bọc trong JSON của SNS | Bật cho `todo-email` và `todo-urgent` | Bên nhận cần metadata (MessageId, attribute, chữ ký): tắt |
| `filter_policy` | Chỉ giao message khớp điều kiện, mặc định theo message attribute | `priority = high` cho `todo-urgent` | Lọc theo nội dung JSON: đặt `filter_policy_scope = "MessageBody"` |
| `redrive_policy` | DLQ cho subscription: message không giao được sau khi hết retry | Không dùng | Đích là HTTP hay Lambda có thể lỗi lâu |

##### 2.2. Queue policy

SNS gửi vào hàng đợi bằng quyền của chính nó, nên mỗi hàng đợi cần **queue policy** (resource-based policy, giống bucket policy ở Bài 24) cho phép `sns.amazonaws.com` gọi `sqs:SendMessage`. Điều kiện `aws:SourceArn` giới hạn đúng topic của lab; thiếu điều kiện này, topic của bất kỳ tài khoản nào cũng gửi được vào hàng đợi.

```hcl
data "aws_iam_policy_document" "queue" {
  for_each = local.queue_senders
  statement {
    sid       = "FromSnsAndEventBridge"
    actions   = ["sqs:SendMessage"]
    resources = [each.value.queue.arn]
    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com", "events.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = each.value.sources
    }
  }
}
```

Policy này dùng chung cho cả SNS và EventBridge (mục 3): mỗi hàng đợi chỉ nhận từ topic `todo-created` và rule tương ứng. Hàng đợi `todo-email` dùng SSE-SQS (Bài 44) nên SNS gửi vào bình thường. Nếu hàng đợi mã hoá bằng KMS key do bạn quản lý, key policy cũng phải cho phép SNS dùng key, một lỗi rất hay gặp khi message "biến mất" giữa SNS và SQS.

##### 2.3. Publish và fan-out

Publish hai message theo đúng dạng mà worker của Bài 44 đọc, một message `priority` thường và một message gấp:

```text
$ M1='{"todo": {"id": "sns-1", "title": "Đi siêu thị", "created_at": 0}, "email": "lan@example.com"}'
$ aws sns publish --topic-arn $TOPIC --message "$M1" --message-attributes '{"priority": {"DataType": "String", "StringValue": "normal"}}' --query MessageId
770e4a57-7827-56d1-bfb6-29cea7dbf7ea
$ M2='{"todo": {"id": "sns-2", "title": "Gấp: gia hạn tên miền", "created_at": 0}, "email": "lan@example.com"}'
$ aws sns publish --topic-arn $TOPIC --message "$M2" --message-attributes '{"priority": {"DataType": "String", "StringValue": "high"}}' --query MessageId
8268552b-14ab-5df1-aece-36b2cb566be8
```

Hàng đợi `todo-inbox` (không bật raw delivery):

```text
$ drain $INBOX | jq -c "{Type, MessageId, TopicArn, Message, priority: .MessageAttributes.priority.Value, SignatureVersion}"
{"Type":"Notification","MessageId":"770e4a57-7827-56d1-bfb6-29cea7dbf7ea","TopicArn":"arn:aws:sns:ap-southeast-1:111122223333:todo-created","Message":"{\"todo\": {\"id\": \"sns-1\", \"title\": \"Đi siêu thị\", \"created_at\": 0}, \"email\": \"lan@example.com\"}","priority":"normal","SignatureVersion":"1"}
{"Type":"Notification","MessageId":"8268552b-14ab-5df1-aece-36b2cb566be8","TopicArn":"arn:aws:sns:ap-southeast-1:111122223333:todo-created","Message":"{\"todo\": {\"id\": \"sns-2\", \"title\": \"Gấp: gia hạn tên miền\", \"created_at\": 0}, \"email\": \"lan@example.com\"}","priority":"high","SignatureVersion":"1"}
$ drain $URGENT
{"todo": {"id": "sns-2", "title": "Gấp: gia hạn tên miền", "created_at": 0}, "email": "lan@example.com"}
```

- `todo-inbox` nhận cả hai message, mỗi message bọc trong JSON của SNS: `Type`, `MessageId` (khớp id lúc publish), `TopicArn`, nội dung gốc trong `Message` dạng chuỗi, `MessageAttributes`, và chữ ký để bên nhận kiểm tra message thật sự đến từ SNS.
- `todo-urgent` chỉ nhận message `priority = high`, và nhận nguyên nội dung vì bật raw delivery. Message `normal` bị filter policy chặn, không tốn chi phí giao.
- `todo-email` cũng nhận nguyên nội dung cả hai message, nên `todo-mailer` gửi hai email mà không phải sửa một dòng code:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-mailer --start-time $START --filter-pattern '{ $.message = "sent" }' --query "events[].message" --output text | jq -c '{sqs_id, to, ses_id: (.ses_id[0:24] + "...")}'
{"sqs_id":"55c589d5-7458-41f1-8635-cdc8c65481ce","to":"success@simulator.amazonses.com","ses_id":"010e01a2747a7c8a-b51dfb4..."}
{"sqs_id":"f4b6d3f0-1a98-49c8-bfff-894b13112d5d","to":"success@simulator.amazonses.com","ses_id":"010e01a2747a7d02-55923be..."}
```

Nếu `todo-email` không bật raw delivery, worker sẽ nhận JSON của SNS và lỗi khi tìm khoá `todo`. Đây là lỗi phổ biến khi chuyển từ "gửi thẳng vào SQS" sang "SNS rồi SQS".

##### 2.4. SNS FIFO và các đích khác

- **SNS FIFO topic** (tên kết thúc bằng `.fifo`) giữ thứ tự và chống trùng như SQS FIFO; subscriber của nó là SQS FIFO (hoặc standard) queue. Dùng khi fan-out mà vẫn cần thứ tự, ví dụ cập nhật giá sản phẩm tới nhiều hệ thống.
- Với đích **Lambda**, SNS gọi function bất đồng bộ (Bài 42): Lambda tự retry 2 lần, nên cấu hình destination khi thất bại trên function.
- Với đích **email**, SNS gửi email xác nhận và chỉ giao sau khi người nhận bấm xác nhận. Đây là cách nhanh để đội vận hành nhận cảnh báo (AWS Budgets ở Bài 2 hay CloudWatch alarm đều gửi được vào SNS topic), nhưng không dùng để gửi email cho người dùng: việc đó là của SES.

#### 3. EventBridge: định tuyến sự kiện theo nội dung

##### 3.1. Event bus và rule

Một sự kiện EventBridge có cấu trúc cố định: `source` (ai gửi), `detail-type` (loại sự kiện), `detail` (nội dung JSON tuỳ ý), cùng `time`, `account`, `region`, `resources`. Rule so khớp các trường này bằng **event pattern**:

```hcl
resource "aws_cloudwatch_event_bus" "todo" {
  name = "todo-bus"
}

# Rule 1: mọi sự kiện của todo app vào inbox
resource "aws_cloudwatch_event_rule" "all" {
  name           = "todo-all"
  event_bus_name = aws_cloudwatch_event_bus.todo.name
  event_pattern  = jsonencode({ source = ["todo.api"] })
}

resource "aws_cloudwatch_event_target" "all" {
  rule           = aws_cloudwatch_event_rule.all.name
  event_bus_name = aws_cloudwatch_event_bus.todo.name
  target_id      = "inbox"
  arn            = aws_sqs_queue.inbox.arn
}

# Rule 2: todo mới có priority high và tiêu đề bắt đầu bằng "Gấp" hoặc hạn trong tháng 12
resource "aws_cloudwatch_event_rule" "high" {
  name           = "todo-high"
  event_bus_name = aws_cloudwatch_event_bus.todo.name
  event_pattern = jsonencode({
    source        = ["todo.api"]
    "detail-type" = ["TodoCreated"]
    detail = {
      priority = ["high"]
      "$or" = [
        { title = [{ prefix = "Gấp" }] },
        { due = [{ prefix = "2026-12" }] }
      ]
    }
  })
}

# Input transformer: chỉ gửi một câu ngắn thay cho cả sự kiện
resource "aws_cloudwatch_event_target" "high" {
  rule           = aws_cloudwatch_event_rule.high.name
  event_bus_name = aws_cloudwatch_event_bus.todo.name
  target_id      = "urgent"
  arn            = aws_sqs_queue.urgent.arn

  input_transformer {
    input_paths = {
      title = "$.detail.title"
      owner = "$.detail.owner"
      time  = "$.time"
    }
    input_template = "\"<owner> cần làm gấp: <title> (tạo lúc <time>)\""
  }
}
```

- Bus `todo-bus` là custom bus riêng cho todo app. Sự kiện của các dịch vụ AWS (EC2 đổi trạng thái, ECS task dừng, GuardDuty phát hiện mối đe doạ ở Bài 37...) chỉ đi vào `default` bus.
- Rule `todo-all` chọn mọi sự kiện có `source = todo.api`.
- Rule `todo-high` chọn sự kiện `TodoCreated` có `priority = high`, và tiêu đề bắt đầu bằng "Gấp" **hoặc** hạn trong tháng 12/2026. Trong một pattern, các trường khác nhau là AND, các giá trị trong một mảng là OR, `$or` nối nhiều nhóm điều kiện.
- Input transformer của `todo-high` lấy ba giá trị bằng JSONPath và ghép thành một câu. Target nhận câu đó thay vì cả sự kiện.

![Trang chi tiết rule todo-high trên bus todo-bus: event pattern với $or gồm prefix của title và prefix của due, priority high, detail-type TodoCreated, source todo.api](/assets/images/post_374/console-01-rule-pattern.jpg)

##### 3.2. Gửi sự kiện

Năm sự kiện, trong đó có một sự kiện có hạn năm 2027, một sự kiện `TodoDeleted`, một sự kiện từ nguồn khác:

```text
$ cat events.json
[
  {"EventBusName": "todo-bus", "Source": "todo.api", "DetailType": "TodoCreated",
   "Detail": "{\"owner\": \"lan\", \"title\": \"Gấp: nộp thuế\", \"priority\": \"high\"}"},
  {"EventBusName": "todo-bus", "Source": "todo.api", "DetailType": "TodoCreated",
   "Detail": "{\"owner\": \"minh\", \"title\": \"Sửa xe\", \"priority\": \"high\", \"due\": \"2026-12-20\"}"},
  {"EventBusName": "todo-bus", "Source": "todo.api", "DetailType": "TodoCreated",
   "Detail": "{\"owner\": \"lan\", \"title\": \"Đọc sách\", \"priority\": \"high\", \"due\": \"2027-01-05\"}"},
  {"EventBusName": "todo-bus", "Source": "todo.api", "DetailType": "TodoDeleted",
   "Detail": "{\"owner\": \"lan\", \"title\": \"Gấp: nộp thuế\", \"priority\": \"high\"}"},
  {"EventBusName": "todo-bus", "Source": "billing.app", "DetailType": "TodoCreated",
   "Detail": "{\"owner\": \"lan\", \"title\": \"Gấp: thanh toán\", \"priority\": \"high\"}"}
]
$ aws events put-events --entries file://events.json --query "{FailedEntryCount:FailedEntryCount, Ids:Entries[].EventId}"
{
    "FailedEntryCount": 0,
    "Ids": [
        "e01a06ee-6063-ea94-6d2a-17e0c3a2ddc3",
        "61cb0429-eeb1-4aa1-f5e9-7cd8706fc8a6",
        "f26393e1-05f0-0852-cfa2-ace03255a1ed",
        "d250c1f8-cd7f-348a-2f5f-d0f863127639",
        "d64f5257-d6c3-5488-1834-08e08dae2cc3"
    ]
}
```

```text
$ drain $INBOX | jq -c '{source, "detail-type": .["detail-type"], title: .detail.title}'
{"source":"todo.api","detail-type":"TodoCreated","title":"Đọc sách"}
{"source":"todo.api","detail-type":"TodoCreated","title":"Gấp: nộp thuế"}
{"source":"todo.api","detail-type":"TodoDeleted","title":"Gấp: nộp thuế"}
{"source":"todo.api","detail-type":"TodoCreated","title":"Sửa xe"}
$ drain $URGENT
"minh cần làm gấp: Sửa xe (tạo lúc 2026-12-14T12:16:06Z)"
"lan cần làm gấp: Gấp: nộp thuế (tạo lúc 2026-12-14T12:16:06Z)"
```

- `todo-inbox` nhận 4 sự kiện có `source = todo.api`; sự kiện từ `billing.app` không khớp rule nào nên bị bỏ, không lỗi. Thứ tự nhận khác thứ tự gửi: EventBridge không bảo đảm thứ tự.
- `todo-urgent` nhận 2 câu do input transformer tạo: "Gấp: nộp thuế" khớp nhờ tiêu đề, "Sửa xe" khớp nhờ hạn 2026-12-20. "Đọc sách" (hạn 2027) và sự kiện `TodoDeleted` không khớp.

Kiểm tra pattern không cần gửi sự kiện thật, bằng `test-event-pattern`:

```text
$ aws events describe-rule --name todo-high --event-bus-name todo-bus --query EventPattern --output text | jq .
{
  "detail": {
    "$or": [
      {
        "title": [
          {
            "prefix": "Gấp"
          }
        ]
      },
      {
        "due": [
          {
            "prefix": "2026-12"
          }
        ]
      }
    ],
    "priority": [
      "high"
    ]
  },
  "detail-type": [
    "TodoCreated"
  ],
  "source": [
    "todo.api"
  ]
}
$ aws events test-event-pattern --event-pattern "$P" --event '{"id": "1", "account": "111122223333", "source": "todo.api", "time": "2026-12-14T12:16:06Z", "region": "ap-southeast-1", "resources": [], "detail-type": "TodoCreated", "detail": {"owner": "lan", "title": "Đọc sách", "priority": "high", "due": "2027-01-05"}}'
{
    "Result": false
}
$ aws events test-event-pattern --event-pattern "$P" --event "$EV"     # đổi due thành 2026-12-31
{
    "Result": true
}
```

Lệnh này rất có ích khi viết pattern cho sự kiện của dịch vụ AWS: lấy một sự kiện mẫu trong tài liệu hay trong console (*Sandbox*), thử pattern trước khi tạo rule.

##### 3.3. Những tính năng khác của EventBridge

- **Target**: Lambda, SQS, SNS, Step Functions, ECS task, Kinesis, API destination (gọi HTTP API bên ngoài với xác thực), event bus của tài khoản khác (cross-account), và nhiều dịch vụ khác. Mỗi rule tối đa 5 target; mỗi target có retry policy và DLQ riêng.
- **Archive và replay**: lưu sự kiện của một bus, rồi phát lại trong một khoảng thời gian, ví dụ sau khi sửa lỗi ở bên nhận.
- **Schema registry**: tự phát hiện cấu trúc sự kiện và sinh code binding.
- **Pipes**: nối một nguồn (SQS, Kinesis, DynamoDB Streams...) tới một đích, có lọc và làm giàu dữ liệu ở giữa, không cần viết Lambda trung gian.

#### 4. EventBridge Scheduler

##### 4.1. Cấu hình

Trước đây, chạy việc theo lịch trên AWS là tạo một **scheduled rule** của EventBridge (console hiện gọi là "Scheduled rules (legacy)"). **EventBridge Scheduler** là dịch vụ riêng, thay thế cách cũ: hỗ trợ múi giờ, lịch chạy một lần, hơn 270 dịch vụ làm target qua universal target, và tới hàng triệu schedule mỗi tài khoản.

```hcl
resource "aws_scheduler_schedule" "reminder" {
  count = var.reminder_at == "" ? 0 : 1
  name  = "todo-reminder"

  schedule_expression          = "at(${var.reminder_at})"
  schedule_expression_timezone = "UTC"
  action_after_completion      = "DELETE" # tự xoá sau khi chạy

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = data.aws_sqs_queue.email.arn
    role_arn = aws_iam_role.scheduler.arn
    input = jsonencode({
      todo  = { id = "reminder", title = "Nhắc việc: nộp báo cáo tuần", created_at = 0 }
      email = "lan@example.com"
    })
    retry_policy {
      maximum_retry_attempts       = 3
      maximum_event_age_in_seconds = 3600
    }
  }
}

# Lặp lại: mỗi 2 phút gửi một message vào inbox
resource "aws_scheduler_schedule" "heartbeat" {
  name                         = "todo-heartbeat"
  state                        = var.heartbeat_enabled ? "ENABLED" : "DISABLED"
  schedule_expression          = "rate(2 minutes)"
  schedule_expression_timezone = "Asia/Ho_Chi_Minh"

  flexible_time_window {
    mode                      = "FLEXIBLE"
    maximum_window_in_minutes = 1
  }

  target {
    arn      = aws_sqs_queue.inbox.arn
    role_arn = aws_iam_role.scheduler.arn
    # Context attribute: Scheduler thay bằng thời điểm dự kiến và id của lần chạy
    input = "{\"kind\": \"heartbeat\", \"scheduled\": \"<aws.scheduler.scheduled-time>\", \"execution\": \"<aws.scheduler.execution-id>\"}"
  }
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `schedule_expression` | `at(yyyy-mm-ddThh:mm:ss)` chạy một lần, `rate(n unit)` lặp theo chu kỳ, `cron(...)` theo lịch | `at(...)` cho nhắc việc, `rate(2 minutes)` cho heartbeat | Việc theo giờ làm việc: `cron(0 9 ? * MON-FRI *)` |
| `schedule_expression_timezone` | Múi giờ để hiểu biểu thức, tự xử lý giờ mùa hè | UTC và Asia/Ho_Chi_Minh | Chạy theo giờ địa phương của người dùng |
| `flexible_time_window` | Cho phép chạy lệch trong một khoảng, để AWS dàn đều tải | Tắt cho nhắc việc, 1 phút cho heartbeat | Nhiều schedule cùng giờ gọi một API: bật để tránh dồn tải |
| `action_after_completion` | Tự xoá schedule một lần sau khi chạy | `DELETE` | Muốn giữ lại để xem lịch sử: `NONE` |
| `target.role_arn` | Role Scheduler dùng để gọi target | Role chỉ có `sqs:SendMessage` lên hai hàng đợi | Mỗi target một quyền tối thiểu |
| `retry_policy` | Số lần thử lại và tuổi tối đa của lần chạy khi target lỗi | 3 lần, 1 giờ | Kèm `dead_letter_config` để giữ lần chạy thất bại |

Khác với SNS và EventBridge rule (dùng resource-based policy trên hàng đợi), Scheduler gọi target bằng một **IAM role** mà nó assume, nên không cần sửa queue policy của `todo-email`.

![Danh sách schedule: todo-reminder và todo-heartbeat trong group default, đều Enabled, target type SQS_SendMessage tới todo-email và todo-inbox](/assets/images/post_374/console-02-schedules.jpg)

##### 4.2. Kết quả

Apply lúc 12:16:40 UTC với `reminder_at = "2026-12-14T12:19:00"` và `heartbeat_enabled = true`. Năm phút sau:

```text
$ aws scheduler list-schedules --query "Schedules[].{Name:Name, State:State}"
[
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-mailer --start-time $START --filter-pattern '{ $.message = "sent" }' --query "events[].message" --output text | jq -c '{timestamp, sqs_id, to}'
        "Name": "todo-heartbeat",
        "State": "ENABLED"
    }
]
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-mailer --start-time $START --filter-pattern '{ $.message = "sent" }' --query "events[].[timestamp, message]" --output text | ...
{"timestamp":"2026-12-14T12:15:14Z","sqs_id":"55c589d5-7458-41f1-8635-cdc8c65481ce","to":"success@simulator.amazonses.com"}
{"timestamp":"2026-12-14T12:15:14Z","sqs_id":"f4b6d3f0-1a98-49c8-bfff-894b13112d5d","to":"success@simulator.amazonses.com"}
{"timestamp":"2026-12-14T12:19:58Z","sqs_id":"addc7a1c-b98d-469b-a840-0cee2a02b66d","to":"success@simulator.amazonses.com"}
$ drain $INBOX
{"kind": "heartbeat", "scheduled": "2026-12-14T12:18:40Z", "execution": "cf6b1fde-a01c-473c-bebd-cd31fa311d42"}
{"kind": "heartbeat", "scheduled": "2026-12-14T12:20:40Z", "execution": "cf6b1fdf-181c-473c-bebd-cd31fa311d42"}
{"kind": "heartbeat", "scheduled": "2026-12-14T12:16:40Z", "execution": "cf6b1fde-281c-473c-bebd-cd31fa311d42"}
```

- `todo-reminder` đã chạy và **tự xoá**: danh sách schedule chỉ còn `todo-heartbeat`.
- Hai email đầu (12:15:14) là của SNS ở mục 2. Email lúc 12:19:58 là email nhắc việc: Scheduler gửi message vào `todo-email` lúc 12:19, `todo-mailer` gửi email sau khi gom batch.
- `todo-heartbeat` chạy lúc 12:16:40, 12:18:40, 12:20:40: lần đầu tính từ lúc tạo schedule, sau đó cứ 2 phút một lần. Các giá trị `<aws.scheduler.scheduled-time>` và `<aws.scheduler.execution-id>` trong input được Scheduler thay bằng giá trị thật của mỗi lần chạy.

Sau đó tôi đặt `heartbeat_enabled = false` và bỏ `reminder_at`. Terraform refresh thấy `todo-reminder` đã không còn trên AWS, bỏ nó khỏi state, và chỉ còn một thay đổi: tắt heartbeat. Với schedule một lần tự xoá, nên coi Terraform là nơi tạo, không phải nơi quản lý lâu dài; ứng dụng thật thường tạo những schedule kiểu này bằng SDK (mỗi todo một lời nhắc).

#### 5. Kiểm tra

**Mức 1, tự kiểm tra bằng script.**

```text
$ bash lab/events-45/check-45.sh
PASS  1. topic todo-created có 3 subscription SQS
PASS  2. message priority normal tới inbox, bị filter policy chặn ở urgent
PASS  3. sự kiện gấp qua rule todo-high, input transformer đổi thành một câu
PASS  4. todo-bus có 2 rule đang bật
PASS  5. schedule todo-heartbeat tồn tại và đã tắt
PASS  6. queue policy của inbox chỉ nhận từ topic và rule của lab
Kết quả: 6 PASS, 0 FAIL
```

Kiểm tra số 2 publish một message thật lên topic, nên `todo-mailer` cũng gửi một email tới mailbox simulator.

**Mức 2, tự làm lại.** Thêm filter policy cho `todo-email` để không gửi email cho todo có attribute `silent = true`. Thêm rule trên `default` bus bắt sự kiện `ECS Task State Change` khi task dừng với `stopCode = EssentialContainerExited` (Bài 40), gửi vào `todo-inbox`.

**Mức 3, trả lời không cần console.** Vì sao nên đặt hàng đợi SQS giữa SNS và mỗi worker thay vì cho SNS gọi thẳng worker? Sự kiện "EC2 instance chuyển sang stopped" đi vào bus nào? Scheduler và scheduled rule của EventBridge khác nhau ở những điểm nào?

#### 6. Dọn tài nguyên

Bài 46 không dùng tới topic, bus hay schedule, nên tôi xoá stack `infra/events`:

```text
$ terraform -chdir=infra/events destroy
...
Apply complete! Resources: 0 added, 0 changed, 17 destroyed.
```

Destroy xoá cả queue policy của `todo-email` mà stack này tạo; hàng đợi `todo-email` và worker của Bài 44 vẫn còn.

#### Tóm tắt

- SQS giữ message cho một consumer; SNS đẩy một message tới mọi subscriber; EventBridge định tuyến sự kiện theo nội dung từ ứng dụng, dịch vụ AWS và SaaS. Mẫu phổ biến: SNS hoặc EventBridge phát, mỗi bên nhận có hàng đợi SQS riêng.
- SNS cần queue policy cho phép `sns.amazonaws.com` gửi vào hàng đợi, giới hạn bằng `aws:SourceArn`; với hàng đợi mã hoá bằng KMS key, key policy cũng phải cho phép SNS.
- Raw message delivery giao nguyên nội dung; tắt nó thì bên nhận nhận JSON của SNS kèm metadata. Filter policy lọc theo attribute hoặc nội dung, message bị lọc không được giao.
- EventBridge: sự kiện có `source`, `detail-type`, `detail`; rule trên một bus chọn sự kiện bằng event pattern (AND giữa các trường, OR trong mảng, `prefix`, `$or`...) và gửi tới tối đa 5 target; input transformer đổi dạng sự kiện. Sự kiện của dịch vụ AWS đi vào `default` bus. Không bảo đảm thứ tự.
- EventBridge Scheduler chạy việc một lần (`at`), lặp (`rate`, `cron`) theo múi giờ, gọi target bằng IAM role, có retry, DLQ, cửa sổ linh hoạt, và tự xoá schedule một lần.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Một sự kiện phải tới nhiều hệ thống, mỗi hệ thống xử lý độc lập | SNS fan-out tới nhiều SQS queue |
| Mỗi subscriber chỉ muốn nhận một phần message | SNS filter policy (hoặc EventBridge rule) |
| Fan-out nhưng phải giữ thứ tự, không trùng | SNS FIFO topic + SQS FIFO queue |
| Phản ứng khi EC2, ECS, CodePipeline... đổi trạng thái | EventBridge rule trên default bus |
| Chạy Lambda mỗi ngày lúc 2 giờ sáng, không dùng server | EventBridge Scheduler (hoặc scheduled rule) với cron |
| Nhận sự kiện từ SaaS (Zendesk, Datadog) | EventBridge partner event source |
| Gửi sự kiện sang tài khoản AWS khác | EventBridge rule với target là event bus của tài khoản kia (+ resource policy của bus) |
| Phát lại các sự kiện đã xảy ra sau khi sửa lỗi | EventBridge archive và replay |
| Gửi cảnh báo qua email, SMS cho đội vận hành | SNS topic với subscription email/SMS (CloudWatch alarm action) |
| Message từ SNS không tới được hàng đợi SQS mã hoá | Key policy của KMS key chưa cho phép SNS |

#### Câu hỏi ôn tập

**1.** Khi có đơn hàng mới, hệ thống cần: trừ kho, gửi email xác nhận, cập nhật báo cáo. Ba việc do ba nhóm khác nhau phát triển và triển khai độc lập; một việc lỗi không được ảnh hưởng hai việc kia. Kiến trúc nào phù hợp?

<details markdown="1"><summary>Đáp án</summary>
Ứng dụng publish sự kiện "đơn hàng mới" lên một SNS topic (hoặc EventBridge bus). Mỗi việc có một SQS queue riêng subscribe vào topic, và worker riêng đọc queue đó. Đây là mẫu fan-out: mỗi queue giữ message cho worker của nó, worker lỗi hay chậm thì message chờ trong queue của nó (có DLQ), các worker khác không bị ảnh hưởng. Thêm việc mới chỉ cần thêm một queue và subscription.
</details>

**2.** Một SQS queue subscribe vào SNS topic nhưng không nhận được message nào, dù publish thành công. Queue dùng mã hoá SSE-KMS với customer managed key. Nguyên nhân có thể là gì?

<details markdown="1"><summary>Đáp án</summary>
Hai chỗ cần kiểm tra. Queue policy phải cho phép principal `sns.amazonaws.com` thực hiện `sqs:SendMessage`, với điều kiện `aws:SourceArn` là ARN của topic. Key policy của KMS key phải cho phép `sns.amazonaws.com` dùng `kms:GenerateDataKey` và `kms:Decrypt`; thiếu quyền này, SNS không ghi được vào queue mã hoá. Khoá do AWS quản lý (`aws/sqs`) không sửa được key policy, nên phải dùng customer managed key hoặc SSE-SQS.
</details>

**3.** Đội vận hành muốn nhận thông báo Slack mỗi khi một ECS task dừng bất thường, mà không viết code theo dõi. Dùng gì?

<details markdown="1"><summary>Đáp án</summary>
Tạo EventBridge rule trên default bus với pattern `source = aws.ecs`, `detail-type = ECS Task State Change`, `detail.lastStatus = STOPPED` (có thể thêm `stopCode`). Target là SNS topic nối với AWS Chatbot (Amazon Q Developer in chat applications) cho Slack, hoặc một API destination gọi webhook của Slack. ECS tự gửi sự kiện vào default bus, không cần code.
</details>

**4.** Ứng dụng cần gửi email nhắc việc đúng 9 giờ sáng theo giờ địa phương của từng người dùng, mỗi người dùng một thời điểm khác nhau, hàng trăm nghìn lời nhắc. Dùng gì để không phải chạy một tiến trình quét database liên tục?

<details markdown="1"><summary>Đáp án</summary>
EventBridge Scheduler: mỗi lời nhắc là một schedule một lần `at(...)` với múi giờ của người dùng, tạo bằng SDK khi người dùng đặt nhắc việc, `action_after_completion = DELETE`, target là SQS queue (hoặc Lambda) gửi email. Scheduler hỗ trợ hàng triệu schedule mỗi tài khoản và xử lý múi giờ, giờ mùa hè.
</details>

**5.** Một subscriber chỉ muốn nhận các message SNS có `order_value` lớn hơn 1.000, trong đó `order_value` nằm trong nội dung JSON của message, không phải message attribute. Làm thế nào?

<details markdown="1"><summary>Đáp án</summary>
Đặt filter policy cho subscription với `FilterPolicyScope = MessageBody` và điều kiện số, ví dụ `{"order_value": [{"numeric": [">", 1000]}]}`. SNS chỉ giao message khớp điều kiện. Mặc định filter policy áp dụng cho message attribute, nên phải đổi scope.
</details>

Bài 46 khép lại nhóm dịch vụ serverless và dữ liệu: điều phối nhiều bước bằng Step Functions, luồng dữ liệu với Kinesis, và lướt qua Athena, Glue, Redshift, EMR, OpenSearch ở mức đủ cho đề thi.
