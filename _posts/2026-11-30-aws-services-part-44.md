---
layout: post
title:  "373. AWS cho backend developer (Bài 44: SQS: hàng đợi, visibility timeout, DLQ, FIFO và worker gửi email qua SES)."
date:   2026-11-30 15:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SQS, SES, Lambda, Serverless, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 44
---
Giả sử todo app gửi email xác nhận mỗi khi người dùng thêm một việc. Cách đơn giản nhất là gọi dịch vụ email ngay trong request `POST /api/todos`. Cách này có ba vấn đề. Request chậm đi bằng đúng thời gian gửi email. Dịch vụ email lỗi hay chậm thì API cũng lỗi theo, dù todo đã được lưu. Và khi nhiều người dùng cùng thêm todo, mọi request cùng gọi dịch vụ email một lúc, trong khi SES của tài khoản mới chỉ cho gửi 1 email mỗi giây.

Cách làm phổ biến là đặt một **hàng đợi** ở giữa: API ghi todo, đưa một message "gửi email cho todo này" vào hàng đợi rồi trả lời ngay; một **worker** đọc hàng đợi và gửi email theo tốc độ của nó. Bài này dựng đúng cấu trúc đó với **Amazon SQS**, worker là một Lambda function, và email gửi qua **Amazon SES**.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu khi nào cần hàng đợi; tạo hàng đợi standard và FIFO; hiểu visibility timeout, long polling, retention; cấu hình DLQ và đưa message từ DLQ về lại hàng đợi gốc; xác minh domain trong SES bằng DKIM và gửi email từ sandbox tới mailbox simulator; viết worker Lambda đọc SQS với báo lỗi từng message; nối API vào hàng đợi.
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** gần như 0: SQS có 1 triệu request miễn phí mỗi tháng (sau đó 0,40 USD mỗi triệu với standard, 0,50 USD với FIFO), SES 0,10 USD cho 1.000 email.
> - **Cần có:** HTTP API, Cognito và `todo-api` của Bài 43; hosted zone Route 53 của tên miền.
> - **Đề thi SAA-C03:** đề hay hỏi: tách các thành phần bằng SQS, standard và FIFO khác nhau thế nào, visibility timeout, DLQ, long polling, delay queue, giới hạn kích thước message, Auto Scaling worker theo độ dài hàng đợi, Lambda đọc SQS.

> **Thuật ngữ trong bài**
> - **Producer, consumer**: bên gửi message vào hàng đợi (ở đây là API) và bên đọc, xử lý message (worker).
> - **Visibility timeout**: thời gian message bị ẩn với các consumer khác sau khi một consumer nhận nó. Consumer phải xoá message trong khoảng thời gian này, nếu không message hiện lại để được xử lý lại.
> - **DLQ (dead-letter queue)**: hàng đợi chứa các message đã được nhận quá số lần cho phép mà vẫn chưa xử lý xong.
> - **Long polling**: consumer chờ tối đa 20 giây cho tới khi có message, thay vì hỏi liên tục và nhận về câu trả lời rỗng.
> - **Message group, deduplication id**: hai khái niệm của hàng đợi FIFO: message cùng nhóm được xử lý theo thứ tự; message cùng deduplication id trong 5 phút chỉ được nhận một lần.
> - **Domain identity, DKIM**: tên miền đã chứng minh với SES là của bạn; chữ ký DKIM gắn vào mỗi email để server nhận kiểm tra email thật sự đến từ tên miền đó.

#### 1. SQS là gì

SQS là hàng đợi message do AWS quản lý: không có server, không cần cài đặt, không giới hạn số message trong hàng đợi. Producer gửi message (tối đa 1 MiB) bằng API `SendMessage`; consumer gọi `ReceiveMessage` để lấy message, xử lý, rồi gọi `DeleteMessage`. SQS **không tự xoá** message khi consumer nhận: nếu consumer chết giữa chừng, message chưa bị xoá sẽ quay lại hàng đợi. Đó là cách SQS bảo đảm không mất việc.

| | Standard | FIFO |
|---|---|---|
| Thứ tự | Gần đúng thứ tự gửi, không bảo đảm | Đúng thứ tự trong mỗi message group |
| Giao message | Ít nhất một lần: thỉnh thoảng một message được nhận hai lần | Đúng một lần trong cửa sổ chống trùng 5 phút |
| Throughput | Gần như không giới hạn | 300 request mỗi giây mỗi API (3.000 message với batch), cao hơn nhiều với high throughput mode |
| Tên hàng đợi | Tuỳ ý | Phải kết thúc bằng `.fifo` |
| Giá (Singapore) | 0,40 USD mỗi triệu request | 0,50 USD mỗi triệu request |
| Dùng khi | Phần lớn công việc nền: gửi email, xử lý ảnh, ghi log | Thứ tự quan trọng: lệnh tài chính, các thay đổi của cùng một bản ghi |

Vì standard queue có thể giao một message hai lần, consumer phải idempotent, giống Lambda bất đồng bộ ở Bài 42.

#### 2. Tạo hàng đợi bằng Terraform

Stack mới `infra/mail` chứa hàng đợi, SES và worker. Hàng đợi email và DLQ của nó:

```hcl
resource "aws_sqs_queue" "email_dlq" {
  name                      = "todo-email-dlq"
  message_retention_seconds = 1209600 # 14 ngày, tối đa: đủ thời gian điều tra
}

resource "aws_sqs_queue" "email" {
  name = "todo-email"
  # Lambda đọc hàng đợi: AWS khuyến nghị visibility timeout ít nhất 6 lần timeout của function
  visibility_timeout_seconds = 60
  message_retention_seconds  = 345600 # 4 ngày, mặc định
  receive_wait_time_seconds  = 20     # long polling
  sqs_managed_sse_enabled    = true

  # Nhận quá 3 lần mà chưa bị xoá: chuyển sang DLQ
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.email_dlq.arn
    maxReceiveCount     = 3
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "email_dlq" {
  queue_url = aws_sqs_queue.email_dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.email.arn]
  })
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `visibility_timeout_seconds` | Thời gian message bị ẩn sau khi được nhận, 0 giây tới 12 giờ, mặc định 30 giây | 60 giây | Phải lớn hơn thời gian xử lý một message; với Lambda, AWS khuyến nghị ít nhất 6 lần timeout của function |
| `message_retention_seconds` | Message chưa bị xoá được giữ bao lâu, 1 phút tới 14 ngày, mặc định 4 ngày | 4 ngày; DLQ 14 ngày | DLQ nên giữ lâu hơn hàng đợi gốc để kịp điều tra |
| `receive_wait_time_seconds` | Long polling: `ReceiveMessage` chờ tối đa bao lâu nếu hàng đợi trống, 0 tới 20 giây | 20 giây | Gần như luôn đặt 20: ít request rỗng hơn, rẻ hơn |
| `delay_seconds` | Message mới bị ẩn bao lâu trước khi được nhận (delay queue), tối đa 15 phút | 0 | Muốn trì hoãn việc, ví dụ gửi email nhắc sau 10 phút |
| `redrive_policy.maxReceiveCount` | Số lần được nhận trước khi bị chuyển sang DLQ | 3 | Lỗi tạm thời hay gặp: tăng; lỗi gần như luôn vĩnh viễn: giảm |
| `sqs_managed_sse_enabled` | Mã hoá message lúc lưu bằng khoá do SQS quản lý | Bật (mặc định cho hàng đợi mới) | Cần kiểm soát khoá, audit: dùng KMS key (Bài 35) |

Stack còn có hai hàng đợi để thử tay: `todo-demo` (visibility timeout 10 giây, DLQ sau 3 lần nhận) và `todo-events.fifo`.

![Trang chi tiết hàng đợi todo-email: kiểu Standard, mã hoá bằng khoá SSE-SQS, dead-letter queue đã bật](/assets/images/post_373/console-01-queue.jpg)

Banner trên cùng giới thiệu **fair queue**, một tính năng mới của standard queue: gắn message group id cho message, SQS sẽ sắp lại thứ tự giao để một "khách hàng ồn ào" gửi quá nhiều message không làm chậm các khách hàng khác.

#### 3. Vòng đời của một message

##### 3.1. Visibility timeout và DLQ

Gửi một message vào `todo-demo`, rồi nhận mà không xoá:

```text
$ aws sqs send-message --queue-url $Q --message-body "Gửi email cho todo 42" --query MessageId
"891463a6-ff7f-4ad5-a9a4-f1f934c2d5fe"
$ date +%T; aws sqs receive-message --queue-url $Q --attribute-names ApproximateReceiveCount --query "Messages[0].{Body:Body, ReceiveCount:Attributes.ApproximateReceiveCount}"
18:59:07
{
    "Body": "Gửi email cho todo 42",
    "ReceiveCount": "1"
}
$ date +%T; aws sqs receive-message ...     # nhận lại ngay
18:59:08
null
$ sleep 11; date +%T; aws sqs receive-message ...
18:59:19
{
    "Body": "Gửi email cho todo 42",
    "ReceiveCount": "2"
}
$ sleep 11; date +%T; aws sqs receive-message ...
18:59:31
{
    "Body": "Gửi email cho todo 42",
    "ReceiveCount": "3"
}
$ sleep 11; date +%T; aws sqs receive-message ...
18:59:43
null
$ aws sqs receive-message --queue-url $DLQ --attribute-names ApproximateReceiveCount --query ...
{
    "Body": "Gửi email cho todo 42",
    "ReceiveCount": "4"
}
```

Theo dòng thời gian:

1. 18:59:07: nhận lần đầu, `ReceiveCount` là 1. Message bị ẩn trong 10 giây.
2. 18:59:08: nhận lại ngay thì không có gì (`null`): message vẫn trong hàng đợi nhưng đang ẩn, consumer khác không thấy.
3. Sau mỗi 11 giây, message hiện lại và được nhận lần 2, lần 3. Trong ứng dụng thật, đó là lúc một worker khác thử xử lý lại message mà worker trước không xử lý xong.
4. Lần nhận thứ 4: message đã vượt `maxReceiveCount = 3`, SQS chuyển nó sang `todo-demo-dlq` thay vì giao tiếp. Trong DLQ, bộ đếm vẫn tiếp tục (4).

Nếu xử lý lâu hơn visibility timeout, consumer có thể gọi `ChangeMessageVisibility` để gia hạn, thay vì để message hiện lại giữa chừng và bị xử lý hai lần.

##### 3.2. Đưa message từ DLQ về lại hàng đợi gốc

DLQ không tự xử lý gì. Sau khi tìm ra và sửa lỗi, ta đưa message về hàng đợi gốc để xử lý lại (**DLQ redrive**). Trong console là nút *Start DLQ redrive*; bằng CLI:

```text
$ aws sqs start-message-move-task --source-arn arn:aws:sqs:ap-southeast-1:111122223333:todo-demo-dlq
{
    "TaskHandle": "eyJ0YXNrSWQiOi..."
}
$ aws sqs list-message-move-tasks --source-arn arn:aws:sqs:ap-southeast-1:111122223333:todo-demo-dlq --query "Results[0].{Status:Status, Moved:ApproximateNumberOfMessagesMoved}"
{
    "Status": "COMPLETED",
    "Moved": 1
}
$ aws sqs receive-message --queue-url $Q --attribute-names ApproximateReceiveCount --query ...
{
    "Body": "Gửi email cho todo 42",
    "ReceiveCount": "1"
}
```

Message quay về `todo-demo` với bộ đếm bắt đầu lại từ 1. Mặc định nó về đúng hàng đợi đã gửi nó sang DLQ; có thể chỉ định hàng đợi đích khác bằng `--destination-arn`.

#### 4. Hàng đợi FIFO

Hàng đợi FIFO yêu cầu mỗi message có **message group id** và **deduplication id** (hoặc bật `content_based_deduplication` để SQS tự băm nội dung thành deduplication id). Gửi bốn sự kiện của hai người dùng, rồi gửi lại một sự kiện:

```text
$ S() { aws sqs send-message --queue-url $F --message-group-id $1 --message-deduplication-id $2 --message-body "$3" --query SequenceNumber --output text; }
$ S lan ev-101 "lan: tạo todo A"
18906840001894383616
$ S lan ev-102 "lan: sửa todo A"
18906840001989103616
$ S minh ev-103 "minh: tạo todo B"
18906840002079727616
$ S lan ev-104 "lan: xoá todo A"
18906840002165487616
$ S lan ev-102 "lan: sửa todo A"     # gửi lại, cùng deduplication id
18906840001989103616
$ aws sqs get-queue-attributes --queue-url $F --attribute-names ApproximateNumberOfMessages --query Attributes
{
    "ApproximateNumberOfMessages": "4"
}
$ RCV() { aws sqs receive-message --queue-url $F --max-number-of-messages $1 --attribute-names MessageGroupId --query "Messages[].[Attributes.MessageGroupId, Body]" --output text; }
$ RCV 2
lan	lan: tạo todo A
lan	lan: sửa todo A
$ RCV 10     # hai message vừa nhận chưa bị xoá
minh	minh: tạo todo B
$ RCV 10
None
```

- Gửi lại `ev-102` trả về **đúng sequence number** của lần gửi trước, và hàng đợi chỉ có 4 message: SQS coi đó là gửi trùng và bỏ qua. Producer gửi lại sau lỗi mạng không tạo message trùng (trong 5 phút).
- `RCV 2` nhận hai message đầu của nhóm `lan` theo đúng thứ tự.
- `RCV 10` ngay sau đó chỉ nhận được message của `minh`. Message thứ ba của `lan` ("xoá todo A") bị giữ lại vì hai message trước của cùng nhóm chưa bị xoá: FIFO không giao message tiếp theo của một nhóm khi message trước của nhóm đó còn đang được xử lý. Nhờ vậy "xoá" không thể được xử lý trước "sửa".
- `RCV 10` lần nữa không nhận được gì: nhóm `lan` vẫn bị khoá tới khi hai message kia bị xoá hoặc hết visibility timeout.

Message group là đơn vị thứ tự và cũng là đơn vị song song: các nhóm khác nhau được xử lý song song. Chọn group id theo thực thể cần giữ thứ tự (người dùng, đơn hàng), không dùng một group id cho mọi message, nếu không cả hàng đợi chỉ xử lý được từng message một.

#### 5. SES: gửi email từ tên miền của mình

##### 5.1. Sandbox

Tài khoản SES mới nằm trong **sandbox** ở mỗi Region:

```text
$ aws sesv2 get-account --query "{ProductionAccessEnabled:ProductionAccessEnabled, SendingEnabled:SendingEnabled, SendQuota:SendQuota}"
{
    "ProductionAccessEnabled": false,
    "SendingEnabled": true,
    "SendQuota": {
        "Max24HourSend": 200.0,
        "MaxSendRate": 1.0,
        "SentLast24Hours": 0.0
    }
}
```

![Trang Account dashboard của SES: tài khoản đang ở sandbox tại Asia Pacific (Singapore), giới hạn 200 email mỗi 24 giờ và 1 email mỗi giây](/assets/images/post_373/console-02-ses-sandbox.jpg)

Trong sandbox, SES chỉ gửi được tới địa chỉ (hoặc tên miền) đã xác minh và tới **mailbox simulator**, tối đa 200 email mỗi ngày, 1 email mỗi giây. Muốn gửi cho người dùng thật, phải gửi yêu cầu **production access** cho AWS, kèm mô tả cách bạn thu thập địa chỉ và xử lý bounce, complaint. Lab không xin production access và chỉ gửi tới mailbox simulator: các địa chỉ `@simulator.amazonses.com` giả lập kết quả gửi (`success@` nhận bình thường, `bounce@` trả về bounce, `complaint@` giả lập người nhận báo spam) mà không có email nào tới hộp thư thật.

##### 5.2. Xác minh tên miền bằng DKIM

```hcl
resource "aws_sesv2_email_identity" "domain" {
  email_identity = var.domain
  # Mặc định: Easy DKIM, khoá RSA 2048 bit do SES tạo và tự xoay vòng
}

# Ba bản ghi CNAME cho DKIM: SES ký mỗi email, server nhận kiểm tra chữ ký qua DNS.
# Khi DKIM xác minh xong, domain identity cũng được xác minh.
resource "aws_route53_record" "dkim" {
  count   = 3
  zone_id = data.aws_route53_zone.main.zone_id
  name    = "${aws_sesv2_email_identity.domain.dkim_signing_attributes[0].tokens[count.index]}._domainkey.${var.domain}"
  type    = "CNAME"
  ttl     = 600
  records = ["${aws_sesv2_email_identity.domain.dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
}
```

SES tạo một cặp khoá RSA cho tên miền và trả về ba token. Ba bản ghi CNAME `<token>._domainkey.example.com` trỏ tới khoá công khai do SES quản lý. Khi SES thấy các bản ghi này trong DNS, tên miền được xác minh. Mỗi email gửi đi được ký bằng khoá riêng; server nhận tra bản ghi DKIM để kiểm tra chữ ký. Email có DKIM hợp lệ ít bị đánh dấu là spam hơn.

```text
$ aws sesv2 get-email-identity --email-identity example.com --query "{IdentityType:IdentityType, VerifiedForSendingStatus:VerifiedForSendingStatus, DkimStatus:DkimAttributes.Status, SigningAttributesOrigin:DkimAttributes.SigningAttributesOrigin, KeyLength:DkimAttributes.CurrentSigningKeyLength}"
{
    "IdentityType": "DOMAIN",
    "VerifiedForSendingStatus": true,
    "DkimStatus": "SUCCESS",
    "SigningAttributesOrigin": "AWS_SES",
    "KeyLength": "RSA_2048_BIT"
}
```

Vì hosted zone nằm ngay trong Route 53, xác minh xong gần như ngay khi `terraform apply` kết thúc. Với DNS ở nơi khác, việc này có thể mất tới 72 giờ. Production nên cấu hình thêm SPF (qua custom MAIL FROM domain) và DMARC, nhưng lab chỉ gửi tới simulator nên không cần.

#### 6. Worker đọc hàng đợi

##### 6.1. Code

Function `todo-mailer` nhận một batch message, gửi email cho từng message, và báo lại những message lỗi:

```python
"""Worker Bài 44: đọc message từ SQS, gửi email thông báo todo mới qua SES."""
import json
import logging
import os

import boto3

logger = logging.getLogger()
ses = boto3.client("sesv2")
FROM = os.environ["MAIL_FROM"]
# SES đang ở sandbox: chỉ gửi được tới địa chỉ đã xác minh hoặc mailbox simulator.
# Lab gửi mọi email tới simulator thay cho địa chỉ thật của người dùng.
TO_OVERRIDE = os.environ.get("MAIL_TO_OVERRIDE")


def send(msg):
    todo = msg["todo"]
    if "poison" in todo["title"]:
        raise ValueError(f"message hỏng: {todo['title']}")
    to = TO_OVERRIDE or msg["email"]
    resp = ses.send_email(
        FromEmailAddress=FROM,
        Destination={"ToAddresses": [to]},
        Content={"Simple": {
            "Subject": {"Data": f"Todo mới: {todo['title']}", "Charset": "UTF-8"},
            "Body": {"Text": {"Data": f"Bạn vừa thêm việc \"{todo['title']}\".", "Charset": "UTF-8"}},
        }},
    )
    return to, resp["MessageId"]


def lambda_handler(event, context):
    failures = []
    for record in event["Records"]:
        msg_id = record["messageId"]
        receive_count = int(record["attributes"]["ApproximateReceiveCount"])
        try:
            to, ses_id = send(json.loads(record["body"]))
            logger.info("sent", extra={"sqs_id": msg_id, "receive_count": receive_count, "to": to, "ses_id": ses_id})
        except Exception as e:
            # Chỉ báo lại message lỗi; các message khác trong batch được xoá khỏi hàng đợi
            logger.error("failed", extra={"sqs_id": msg_id, "receive_count": receive_count,
                                          "error": f"{type(e).__name__}: {e}"})
            failures.append({"itemIdentifier": msg_id})
    return {"batchItemFailures": failures}
```

Lambda đọc SQS qua **event source mapping** (Bài 42): Lambda tự long poll hàng đợi, gom message thành batch, gọi function. Nếu function chạy xong không lỗi, Lambda xoá **cả batch** khỏi hàng đợi; nếu function ném lỗi, **cả batch** hiện lại sau visibility timeout, kể cả các message đã gửi email thành công, và chúng sẽ bị gửi lại.

`batchItemFailures` giải quyết vấn đề đó: function không ném lỗi mà trả về danh sách id của message lỗi. Lambda chỉ xoá các message thành công; message lỗi hiện lại để được thử tiếp, và sau 3 lần vào DLQ theo `redrive_policy` của hàng đợi. Với SQS, DLQ được cấu hình trên **hàng đợi**, không phải trên function hay mapping như với stream ở Bài 42.

##### 6.2. Event source mapping

```hcl
resource "aws_lambda_event_source_mapping" "mailer" {
  event_source_arn                   = aws_sqs_queue.email.arn
  function_name                      = aws_lambda_function.mailer.arn
  batch_size                         = 5
  maximum_batching_window_in_seconds = 2
  function_response_types            = ["ReportBatchItemFailures"] # cho phép báo lỗi từng message

  # Giới hạn số function chạy cùng lúc cho hàng đợi này (2 tới 1000)
  scaling_config {
    maximum_concurrency = 2
  }
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `batch_size` | Số message tối đa mỗi lần gọi, 1 tới 10.000 | 5 | Message xử lý nhanh: tăng để giảm số lần gọi; trên 10 cần `maximum_batching_window_in_seconds` |
| `maximum_batching_window_in_seconds` | Chờ tối đa bao lâu để gom batch | 2 giây | Cần gửi ngay: 0 |
| `function_response_types` | `ReportBatchItemFailures` cho phép trả về danh sách message lỗi | Bật | Gần như luôn bật với SQS |
| `scaling_config.maximum_concurrency` | Số function tối đa chạy cùng lúc cho hàng đợi này, 2 tới 1.000 | 2 | Bảo vệ hệ thống phía sau (SES chỉ cho 1 email mỗi giây trong sandbox, database có giới hạn kết nối) |

Execution role cần `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:GetQueueAttributes` trên hàng đợi (mapping dùng role của function để đọc), và `ses:SendEmail` trên domain identity. Khi lưu lượng tăng, Lambda tự tăng số bộ poll và số function chạy song song cho hàng đợi, tới `maximum_concurrency` hoặc giới hạn concurrency của tài khoản.

`maximum_concurrency` khác reserved concurrency ở Bài 42: khi chạm `maximum_concurrency`, Lambda đơn giản là đọc hàng đợi chậm lại, message nằm chờ trong hàng đợi. Còn khi function bị throttle vì reserved concurrency, message đã đọc lên bị trả lại hàng đợi, tăng `ReceiveCount`, và có thể rơi vào DLQ dù không lỗi gì.

#### 7. Nối API vào hàng đợi

##### 7.1. Thay đổi code và quyền

Handler của `todo-api` chỉ đưa message vào hàng đợi sau khi lưu todo:

```python
EMAIL_QUEUE_URL = os.environ.get("EMAIL_QUEUE_URL")
sqs = boto3.client("sqs") if EMAIL_QUEUE_URL else None
...
            todo = todo_core.add_todo(owner_of(event), title, due)
            # Bài 44: không gửi email ở đây; chỉ đưa việc vào hàng đợi rồi trả lời ngay
            email = claims_of(event).get("email")
            if sqs and email:
                sqs.send_message(QueueUrl=EMAIL_QUEUE_URL, MessageBody=json.dumps({"todo": todo, "email": email}))
            return respond(201, todo)
```

Email lấy từ claim `email` của ID token mà JWT authorizer (Bài 43) đã kiểm tra. Stack `infra/lambda` thêm biến `email_queue_name`: khi có giá trị, role của `todo-api` được thêm quyền `sqs:SendMessage` lên hàng đợi đó và function nhận biến môi trường `EMAIL_QUEUE_URL`.

##### 7.2. Một bản deploy lỗi và rollback bằng alias

Lần apply đầu, alias `live` chuyển thẳng sang version 8. Mọi request `POST` qua API đều lỗi:

```text
$ for t in "Mua vé tàu" "Đặt lịch khám răng" "poison: dữ liệu hỏng" "Trả sách thư viện"; do
    curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -X POST https://api.example.com/api/todos \
      -H "Authorization: Bearer $ID_LAN" -d "{\"title\": \"$t\"}"; done
500 1.714499s
500 0.710046s
500 0.644271s
500 0.674126s
```

Log của `todo-api` báo `NameError: name 'boto3' is not defined`: lệnh sửa file của tôi đã thêm dòng `import boto3` vào sai chỗ, và lỗi xảy ra ngay lúc nạp module. Vì API gọi qua alias, rollback chỉ là trỏ alias về version cũ, không cần build hay deploy lại code:

```text
$ aws lambda update-alias --function-name todo-api --name live --function-version 7 --query "{Name:Name, FunctionVersion:FunctionVersion}"
{
    "Name": "live",
    "FunctionVersion": "7"
}
$ curl -s https://api.example.com/api/info | jq -c "{version, function_version}"
{"version":null,"function_version":null}
$ sleep 3; curl -s https://api.example.com/api/info | jq -c "{version, function_version}"
{"version":"l5","function_version":"7"}
```

Request đầu tiên ngay sau `update-alias` vẫn chưa trả về đúng JSON; vài giây sau, API đã chạy version 7. Sau khi sửa import, tôi deploy lại theo cách an toàn hơn: đặt `live_version = "7"` để Terraform publish version 9 mà không đổi alias, gọi thử version 9 trực tiếp với một event giả lập request đã xác thực, rồi mới chuyển alias:

```text
$ E='{"rawPath": "/api/todos", "body": "{\"title\": \"Thử version mới\"}", "requestContext": {"http": {"method": "POST"}, "authorizer": {"jwt": {"claims": {"sub": "smoke-test", "email": "success@simulator.amazonses.com"}}}}}'
$ aws lambda invoke --function-name todo-api --qualifier 9 --payload "$E" --cli-binary-format raw-in-base64-out out.json --query "{StatusCode:StatusCode, FunctionError:FunctionError}"; jq -c . out.json
{
    "StatusCode": 200,
    "FunctionError": null
}
{"statusCode":201,"headers":{"Content-Type":"application/json; charset=utf-8"},"body":"{\"id\": \"1797249835402-d8c246\", \"title\": \"Thử version mới\", \"created_at\": 1797249835}"}
```

Đây là phiên bản thủ công của canary ở Bài 42. Với production, chia một phần nhỏ traffic cho version mới bằng CodeDeploy, kèm alarm trên lỗi 5xx, sẽ tự rollback mà không cần người theo dõi.

##### 7.3. Từ request tới email

Sau khi alias trỏ version 9, thêm bốn todo qua `https://api.example.com`:

```text
$ for t in "Mua vé tàu" "Đặt lịch khám răng" "poison: dữ liệu hỏng" "Trả sách thư viện"; do
    curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -X POST https://api.example.com/api/todos \
      -H "Authorization: Bearer $ID_LAN" -d "{\"title\": \"$t\"}"; done
201 0.273721s
201 0.210154s
201 0.254536s
201 0.180662s
```

Mỗi request mất khoảng 0,2 giây: API trả lời ngay khi ghi xong DynamoDB và SQS, không chờ email. Log của worker:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-mailer --start-time $START --query "events[].message" --output text   # rút gọn: chỉ giữ dòng sent, failed và vài trường
{"time": "12:04:46", "message": "sent", "requestId": "48fa752f", "receive_count": 1, "to": "success@simulator.amazonses.com", "ses_id": "010e01a27470e817-a7fc7d5..."}
{"time": "12:04:46", "message": "failed", "requestId": "48fa752f", "receive_count": 1, "error": "ValueError: message hỏng: poison: dữ liệu hỏng"}
{"time": "12:04:46", "message": "sent", "requestId": "1ea482d1", "receive_count": 1, "to": "success@simulator.amazonses.com", "ses_id": "010e01a27470e95a-32d5f82..."}
{"time": "12:04:46", "message": "sent", "requestId": "1ea482d1", "receive_count": 1, "to": "success@simulator.amazonses.com", "ses_id": "010e01a27470e9d4-1786d84..."}
{"time": "12:05:46", "message": "failed", "requestId": "d24a68d7", "receive_count": 2, "error": "ValueError: message hỏng: poison: dữ liệu hỏng"}
{"time": "12:06:46", "message": "failed", "requestId": "3d60d864", "receive_count": 3, "error": "ValueError: message hỏng: poison: dữ liệu hỏng"}
```

- Bốn message được chia thành hai batch, mỗi batch 2 message, xử lý song song (`maximum_concurrency = 2`). Ba email gửi thành công tới mailbox simulator.
- Message `poison` lỗi, được báo trong `batchItemFailures`. Message cùng batch với nó ("Mua vé tàu") đã gửi xong và không bị gửi lại.
- Message lỗi hiện lại đúng sau 60 giây (visibility timeout), được thử lần 2 lúc 12:05:46, lần 3 lúc 12:06:46, rồi bị chuyển sang DLQ:

```text
$ aws sqs receive-message --queue-url $DLQ --attribute-names All --query "Messages[0].{Body:Body, ReceiveCount:Attributes.ApproximateReceiveCount, DeadLetterSource:Attributes.DeadLetterQueueSourceArn}"
{
    "Body": "{\"todo\": {\"id\": \"1797249865973-4e1d1b\", \"title\": \"poison: d\\u1eef li\\u1ec7u h\\u1ecfng\", \"created_at\": 1797249865}, \"email\": \"lan@example.com\"}",
    "ReceiveCount": "5",
    "DeadLetterSource": "arn:aws:sqs:ap-southeast-1:111122223333:todo-email"
}
```

`DeadLetterQueueSourceArn` cho biết message đến từ hàng đợi nào, và nội dung message còn nguyên để sửa lỗi rồi redrive như mục 3.2. Metric của SES xác nhận bốn email (gồm cả email của lần thử version 9) được gửi và tới nơi:

```text
$ aws cloudwatch get-metric-statistics --namespace AWS/SES --metric-name Send --start-time $START --end-time $END --period 1800 --statistics Sum --query "Datapoints[].Sum" --output text
4.0
$ aws cloudwatch get-metric-statistics --namespace AWS/SES --metric-name Delivery --start-time $START --end-time $END --period 1800 --statistics Sum --query "Datapoints[].Sum" --output text
4.0
$ aws cloudwatch get-metric-statistics --namespace AWS/SES --metric-name Bounce --start-time $START --end-time $END --period 1800 --statistics Sum --query "Datapoints[].Sum" --output text
(không có datapoint)
```

Production nên cấu hình **configuration set** của SES để gửi sự kiện bounce, complaint tới SNS hay EventBridge, và ngừng gửi tới các địa chỉ bị bounce. SES theo dõi tỉ lệ bounce và complaint của tài khoản, và có thể tạm dừng quyền gửi nếu tỉ lệ này quá cao.

##### 7.4. Khi lưu lượng lớn hơn: worker trên EC2 hoặc ECS

Lambda không phải consumer duy nhất. Worker chạy trên EC2 Auto Scaling group hay ECS service (Bài 18, 40) tự gọi `ReceiveMessage` trong vòng lặp. Khi đó số worker nên tăng giảm theo **độ dài hàng đợi**: metric `ApproximateNumberOfMessagesVisible` của SQS, hoặc tốt hơn là "số message mỗi worker" (backlog per instance) làm metric cho target tracking (Bài 19). Đây là một mẫu kiến trúc rất hay gặp trong đề thi.

#### 8. Kiểm tra

**Mức 1, tự kiểm tra bằng script.**

```text
$ bash lab/sqs-44/check-44.sh example.com
PASS  1. domain example.com đã xác minh, DKIM SUCCESS
PASS  2. todo-email: visibility 60 giây, DLQ sau 3 lần nhận
PASS  3. todo-mailer đọc hàng đợi, báo lỗi từng message, tối đa 2 function cùng lúc
PASS  4. todo-api (alias live) biết URL hàng đợi
PASS  5. todo-mailer đã gửi 4 email
PASS  6. DLQ giữ 1 message lỗi
Kết quả: 6 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Sửa `todo-mailer` để coi `poison` là lỗi tạm thời trong 2 lần đầu (dựa vào `ApproximateReceiveCount`), rồi xem message được gửi thành công ở lần thứ 3. Thêm `delay_seconds = 30` cho `todo-email` và đo thời gian từ lúc gọi API tới lúc email được gửi.

**Mức 3, trả lời không cần console.** Worker xử lý mỗi message mất 2 phút, visibility timeout là 30 giây: chuyện gì xảy ra? Vì sao nên dùng `batchItemFailures` thay cho ném lỗi khi một message trong batch hỏng? Hàng đợi FIFO với một message group id duy nhất cho mọi message có xử lý song song được không?

#### 9. Dọn tài nguyên

Bài 45 dùng tiếp hàng đợi `todo-email` (làm đích của SNS và EventBridge), API và Cognito, nên giữ nguyên. Hàng đợi SQS không tính phí theo giờ. Nếu dừng ở bài này, đặt `email_queue_name = ""` trong `infra/lambda` và apply (để `todo-api` không còn gửi vào hàng đợi), rồi:

```text
$ terraform -chdir=infra/mail destroy
```

Destroy xoá cả domain identity và ba bản ghi DKIM.

#### Tóm tắt

- Hàng đợi tách producer khỏi consumer: API trả lời nhanh, việc chậm chạy nền theo tốc độ của worker, lỗi của dịch vụ phía sau không làm lỗi request, message chờ trong hàng đợi khi worker quá tải.
- SQS không tự xoá message khi giao; consumer phải xoá trước khi hết visibility timeout, nếu không message hiện lại và được xử lý lại. Standard queue giao ít nhất một lần và không bảo đảm thứ tự; FIFO giữ thứ tự trong mỗi message group và chống trùng trong 5 phút.
- DLQ nhận message đã bị nhận quá `maxReceiveCount` lần; DLQ redrive đưa message về hàng đợi gốc sau khi sửa lỗi. DLQ của hàng đợi FIFO cũng phải là FIFO.
- Long polling (tới 20 giây) giảm request rỗng; delay queue trì hoãn message tới 15 phút; message tối đa 1 MiB (lớn hơn thì lưu S3 và gửi đường dẫn); retention tối đa 14 ngày.
- Lambda đọc SQS qua event source mapping; dùng `ReportBatchItemFailures` để chỉ thử lại message lỗi; `maximum_concurrency` giới hạn tốc độ đọc; visibility timeout nên ít nhất 6 lần timeout của function.
- SES cần domain identity (DKIM qua DNS); tài khoản mới ở sandbox, chỉ gửi tới địa chỉ đã xác minh và mailbox simulator, cần xin production access để gửi cho người dùng thật.
- Đi qua alias giúp rollback một bản deploy lỗi trong vài giây.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Tách các thành phần để một phần lỗi hay chậm không ảnh hưởng phần khác | SQS giữa producer và consumer |
| Lưu lượng tăng đột biến, backend xử lý không kịp, không được mất request | SQS làm bộ đệm, worker đọc theo tốc độ của nó |
| Message được xử lý hai lần | Visibility timeout ngắn hơn thời gian xử lý; hoặc standard queue giao trùng, cần idempotent |
| Giữ đúng thứ tự, không xử lý trùng | FIFO queue, message group id, deduplication id |
| Message lỗi liên tục, làm tắc hàng đợi | DLQ với `maxReceiveCount` |
| Giảm chi phí và request rỗng khi đọc hàng đợi | Long polling (`ReceiveMessageWaitTimeSeconds` tới 20) |
| Trì hoãn xử lý message mới vài phút | Delay queue (`DelaySeconds`, tối đa 15 phút) |
| Message lớn hơn 1 MiB | Lưu nội dung trên S3, gửi tham chiếu qua SQS (Extended Client Library) |
| Worker trên EC2 cần tăng giảm theo khối lượng việc | Auto Scaling theo số message trong hàng đợi (backlog per instance) |
| Lambda đọc SQS, một message lỗi làm cả batch bị xử lý lại | `ReportBatchItemFailures` (partial batch response) |
| Gửi email giao dịch số lượng lớn | Amazon SES (domain identity, DKIM, production access) |

#### Câu hỏi ôn tập

**1.** Worker xử lý một message mất khoảng 3 phút. Nhóm vận hành thấy nhiều message được xử lý hai lần dù chỉ có một worker. Nguyên nhân và cách sửa?

<details markdown="1"><summary>Đáp án</summary>
Visibility timeout (mặc định 30 giây) ngắn hơn thời gian xử lý. Khi hết timeout mà message chưa bị xoá, nó hiện lại và được nhận lần nữa. Sửa: tăng visibility timeout của hàng đợi lớn hơn thời gian xử lý (có dư), hoặc để worker gọi `ChangeMessageVisibility` gia hạn trong lúc xử lý. Code vẫn nên idempotent vì standard queue có thể giao trùng.
</details>

**2.** Hệ thống xử lý lệnh chuyển tiền của từng tài khoản. Các lệnh của cùng một tài khoản phải được xử lý đúng thứ tự và không được xử lý trùng, nhưng các tài khoản khác nhau xử lý song song được. Thiết kế hàng đợi thế nào?

<details markdown="1"><summary>Đáp án</summary>
Dùng SQS FIFO queue, message group id là id tài khoản, deduplication id là id của lệnh (hoặc bật content-based deduplication). Lệnh cùng tài khoản được giao theo thứ tự và lệnh kế tiếp chỉ được giao khi lệnh trước đã xử lý xong; các tài khoản khác nhau là các group khác nhau nên được xử lý song song. Gửi trùng trong 5 phút bị bỏ qua.
</details>

**3.** Một ứng dụng đọc SQS bằng vòng lặp `ReceiveMessage` liên tục, phần lớn thời gian hàng đợi trống, hoá đơn SQS cao bất thường. Cách giảm chi phí đơn giản nhất?

<details markdown="1"><summary>Đáp án</summary>
Bật long polling: đặt `ReceiveMessageWaitTimeSeconds` (của hàng đợi hoặc trong từng request `WaitTimeSeconds`) lên tới 20 giây. Mỗi request chờ tới khi có message hoặc hết 20 giây, thay vì trả về rỗng ngay, nên số request giảm mạnh. Nhận theo batch (tới 10 message mỗi request) cũng giảm số request.
</details>

**4.** Lambda function đọc SQS với batch size 10. Khi một message trong batch lỗi, cả 10 message bị xử lý lại, gây gửi email trùng. Cách khắc phục?

<details markdown="1"><summary>Đáp án</summary>
Bật `ReportBatchItemFailures` cho event source mapping và để function trả về `batchItemFailures` chứa id của các message lỗi thay vì ném lỗi. Lambda chỉ trả các message đó về hàng đợi, các message thành công bị xoá. Cấu hình DLQ trên hàng đợi để message lỗi mãi không bị thử vô hạn.
</details>

**5.** Một ứng dụng web chạy trên Auto Scaling group gửi việc xử lý video vào SQS; các worker trên một Auto Scaling group khác đọc hàng đợi. Nên scale nhóm worker theo metric nào?

<details markdown="1"><summary>Đáp án</summary>
Theo độ dài hàng đợi: `ApproximateNumberOfMessagesVisible` của SQS, tốt nhất là chia cho số instance đang chạy để có "backlog per instance", rồi dùng target tracking với giá trị mục tiêu bằng số message một instance xử lý được trong thời gian chấp nhận được. CPU của worker không phản ánh đúng lượng việc đang chờ.
</details>

Bài 45 dùng SNS và EventBridge để phát một sự kiện tới nhiều nơi cùng lúc (fan-out), lọc sự kiện bằng rule, và chạy việc theo lịch bằng EventBridge Scheduler.
