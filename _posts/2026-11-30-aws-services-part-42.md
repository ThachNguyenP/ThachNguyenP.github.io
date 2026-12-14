---
layout: post
title:  "359. AWS cho backend developer (Bài 42: Lambda phần 2: gọi đồng bộ và bất đồng bộ, event source mapping, concurrency, version và alias, Lambda trong VPC)."
date:   2026-11-30 14:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Lambda, Serverless, DynamoDB Streams, VPC, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 42
---
Bài 41 gọi function theo một cách duy nhất: gửi request rồi chờ kết quả. Trong hệ thống thật, phần lớn function không được gọi như vậy. Function gửi email chạy sau khi API đã trả lời người dùng; function ghi lịch sử chạy mỗi khi bảng DynamoDB thay đổi; function xử lý đơn hàng đọc từ hàng đợi. Mỗi cách gọi có cách retry và cách xử lý lỗi riêng, và hiểu sai chúng là nguồn gốc của mất dữ liệu hoặc xử lý trùng.

Bài này đi qua ba cách gọi của Lambda bằng ba function thật: `todo-api` (đồng bộ), `todo-notify` (bất đồng bộ, có retry và destination) và `todo-audit` (event source mapping đọc DynamoDB stream). Sau đó là concurrency, nơi tài khoản lab gặp một giới hạn thật, version và alias để chia traffic khi deploy, và cuối cùng là đặt function vào VPC.

> **Trong bài này**
> - **Bạn sẽ làm được:** phân biệt gọi đồng bộ, bất đồng bộ và event source mapping, và cách mỗi loại retry; cấu hình retry, thời gian sống của event và destination cho lỗi; đọc DynamoDB stream bằng event source mapping với batch, filter và chia đôi batch lỗi; hiểu concurrency, throttling, reserved và provisioned concurrency; publish version, tạo alias và chia traffic giữa hai version; đặt function vào subnet private và biết nó còn gọi được những gì.
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** gần như 0: vài trăm lần gọi Lambda, một hàng đợi SQS, ENI của Lambda trong VPC không tính phí.
> - **Cần có:** stack `infra/lambda` của Bài 41, bảng `todos` có bật stream (Bài 33), VPC của Bài 9 với gateway endpoint DynamoDB.
> - **Đề thi SAA-C03:** đề hay hỏi: xử lý lỗi của Lambda bất đồng bộ (DLQ, destination), Lambda đọc SQS, Kinesis, DynamoDB Streams, throttling và reserved concurrency, provisioned concurrency cho độ trễ thấp, alias với traffic shifting, Lambda trong VPC cần NAT hoặc endpoint để gọi ra ngoài.

> **Thuật ngữ trong bài**
> - **Invocation type**: `RequestResponse` (đồng bộ, chờ kết quả) hoặc `Event` (bất đồng bộ, Lambda nhận event vào hàng đợi nội bộ rồi trả lời ngay).
> - **Destination**: nơi Lambda gửi kết quả của một lần gọi bất đồng bộ (thành công hoặc thất bại): SQS, SNS, EventBridge, một function khác, hoặc S3.
> - **Event source mapping**: tài nguyên của Lambda tự đọc (poll) một nguồn như SQS, Kinesis, DynamoDB Streams, Kafka, gom bản ghi thành batch rồi gọi function.
> - **Concurrency**: số môi trường thực thi đang xử lý request cùng lúc.
> - **Throttling**: Lambda từ chối lần gọi vì đã chạm giới hạn concurrency.
> - **Version**: bản chụp bất biến của code và cấu hình function, đánh số 1, 2, 3...
> - **Alias**: tên trỏ tới một version (hoặc chia traffic giữa hai version), ví dụ `live`.

#### 1. Ba cách một function được gọi

| | Đồng bộ | Bất đồng bộ | Event source mapping |
|---|---|---|---|
| Ai gọi | Client, API Gateway, Function URL, ALB | S3, SNS, EventBridge, CloudWatch Logs, client với `--invocation-type Event` | Lambda tự poll SQS, Kinesis, DynamoDB Streams, Amazon MQ, Kafka |
| Người gọi nhận gì | Kết quả hoặc lỗi của function | Chỉ `202 Accepted`, không biết kết quả | Không có người gọi trực tiếp |
| Ai retry khi lỗi | Người gọi tự quyết định | Lambda, tối đa 2 lần nữa | Lambda, theo cấu hình của mapping |
| Lỗi cuối cùng đi đâu | Trả về người gọi | Destination khi thất bại, hoặc DLQ | Destination khi thất bại (stream), DLQ của chính queue (SQS) |
| Ví dụ trong series | Todo API (Bài 41, 43) | Gửi thông báo (bài này), xử lý file S3 | Ghi lịch sử từ stream (bài này), worker SQS (Bài 44) |

Bài này lần lượt thử từng cột.

#### 2. Gọi đồng bộ

Function `todo-notify` giả lập việc gửi thông báo khi có todo mới; event có `"fail": true` thì ném lỗi:

```python
"""Bài 42: function gọi bất đồng bộ (InvocationType=Event).

Giả lập việc gửi thông báo khi có todo mới. Event có "fail": true thì ném lỗi,
để quan sát Lambda retry rồi gửi event thất bại tới destination.
"""
import logging
import os

logger = logging.getLogger()


def lambda_handler(event, context):
    # Mỗi lần retry, Lambda gọi lại với cùng event và cùng request id
    logger.info("notify", extra={"todo": event.get("title"), "request_id": context.aws_request_id})
    if event.get("fail"):
        raise RuntimeError(f"không gửi được thông báo cho '{event.get('title')}'")
    return {"sent": True, "title": event.get("title"), "stage": os.environ.get("STAGE")}
```

Gọi đồng bộ là mặc định của `aws lambda invoke`:

```text
$ aws lambda invoke --function-name todo-notify --payload '{"title": "Học Lambda"}' \
    --cli-binary-format raw-in-base64-out out.json; cat out.json
{
    "StatusCode": 200,
    "ExecutedVersion": "$LATEST"
}
{"sent": true, "title": "Học Lambda", "stage": "lab"}
$ aws lambda invoke --function-name todo-notify --payload '{"title": "Học Lambda", "fail": true}' \
    --cli-binary-format raw-in-base64-out out.json; cat out.json
{
    "StatusCode": 200,
    "FunctionError": "Unhandled",
    "ExecutedVersion": "$LATEST"
}
{"errorMessage": "không gửi được thông báo cho 'Học Lambda'", "errorType": "RuntimeError", "requestId": "2de696ea-2a52-4a25-a75d-4f009132b2e0", "stackTrace": ["  File \"/var/task/handler.py\", line 16, in lambda_handler\n    raise RuntimeError(f\"không gửi được thông báo cho '{event.get('title')}'\")\n"]}
```

Điều cần để ý ở lần gọi lỗi: `StatusCode` vẫn là **200**. Với Lambda, 200 nghĩa là "Lambda đã gọi được function", không phải "function chạy thành công". Lỗi của code nằm ở trường **`FunctionError: Unhandled`** và trong payload trả về (loại lỗi, thông báo, stack trace). Code gọi Lambda trực tiếp bằng SDK phải kiểm tra `FunctionError`, không chỉ status code. Lambda **không** retry lần gọi đồng bộ: người gọi tự quyết định có thử lại hay không.

#### 3. Gọi bất đồng bộ: retry và destination

##### 3.1. Cấu hình

Với lần gọi bất đồng bộ, Lambda đưa event vào một hàng đợi nội bộ, trả lời người gọi ngay, rồi gọi function sau. Nếu function lỗi, Lambda tự gọi lại. Phần cấu hình này nằm trong `infra/lambda/async.tf`:

```hcl
resource "aws_lambda_function_event_invoke_config" "notify" {
  function_name                = aws_lambda_function.notify.function_name
  maximum_retry_attempts       = 2    # 0 tới 2, mặc định 2
  maximum_event_age_in_seconds = 3600 # 60 giây tới 6 giờ, mặc định 6 giờ

  destination_config {
    on_failure {
      destination = aws_sqs_queue.failed.arn
    }
  }
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `maximum_retry_attempts` | Số lần Lambda gọi lại khi function lỗi, 0 tới 2 | 2 (mặc định) | Việc không idempotent (gửi email, trừ tiền): đặt 0 và tự xử lý |
| `maximum_event_age_in_seconds` | Event chờ trong hàng đợi nội bộ quá lâu thì bỏ, 60 giây tới 6 giờ | 1 giờ | Việc mất giá trị nhanh (thông báo thời gian thực): giảm |
| `destination_config.on_failure` | Nơi nhận event khi đã hết lần thử hoặc quá tuổi | Hàng đợi SQS `todo-lambda-failed` | Cần cảnh báo ngay: SNS hoặc EventBridge |
| `destination_config.on_success` | Nơi nhận kết quả khi thành công | Không dùng | Nối tiếp một bước xử lý khác mà không viết code gọi |

Execution role của function cần quyền `sqs:SendMessage` lên hàng đợi đích: destination được gửi bằng quyền của function.

##### 3.2. Một event lỗi đi qua ba lần thử

```text
$ aws lambda invoke --function-name todo-notify --invocation-type Event \
    --payload '{"title": "Viết handler", "fail": true}' --cli-binary-format raw-in-base64-out out.json
{
    "StatusCode": 202
}
$ cat out.json

```

`StatusCode: 202` và `out.json` rỗng: người gọi chỉ biết event đã được nhận. Log của function cho thấy những gì xảy ra sau đó:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-notify --start-time $START \
    --filter-pattern '{ $.message = "notify" }' --query "events[].message" --output text
{"timestamp": "2026-12-14T11:19:24Z", "level": "INFO", "message": "notify", "logger": "root", "requestId": "ea37b1ba-3086-424f-a74a-97f5106dd66f", "todo": "Viết handler", "request_id": "ea37b1ba-3086-424f-a74a-97f5106dd66f"}
{"timestamp": "2026-12-14T11:20:17Z", "level": "INFO", "message": "notify", "logger": "root", "requestId": "ea37b1ba-3086-424f-a74a-97f5106dd66f", "todo": "Viết handler", "request_id": "ea37b1ba-3086-424f-a74a-97f5106dd66f"}
{"timestamp": "2026-12-14T11:22:32Z", "level": "INFO", "message": "notify", "logger": "root", "requestId": "ea37b1ba-3086-424f-a74a-97f5106dd66f", "todo": "Viết handler", "request_id": "ea37b1ba-3086-424f-a74a-97f5106dd66f"}
```

Ba lần chạy với **cùng `requestId`**: lần đầu lúc 11:19:24, lần thử lại thứ nhất sau khoảng 1 phút (11:20:17), lần thứ hai sau khoảng 2 phút nữa (11:22:32). Lambda giãn thời gian giữa các lần thử để lỗi tạm thời (database quá tải, API bên ngoài chậm) có cơ hội tự hết. Hệ quả: function bất đồng bộ phải **idempotent**, chạy hai lần với cùng event không được gửi hai email. Cách thường dùng là ghi `requestId` hoặc một khoá của nghiệp vụ vào DynamoDB với điều kiện "chưa tồn tại" trước khi làm việc.

Sau lần thử cuối, event được gửi tới hàng đợi lỗi. Đọc hàng đợi:

```text
$ aws sqs receive-message --queue-url $QUEUE_URL --query "Messages[0].Body" --output text | jq .
{
  "version": "1.0",
  "timestamp": "2026-12-14T11:22:32.856Z",
  "requestContext": {
    "requestId": "ea37b1ba-3086-424f-a74a-97f5106dd66f",
    "functionArn": "arn:aws:lambda:ap-southeast-1:111122223333:function:todo-notify:$LATEST",
    "condition": "RetriesExhausted",
    "approximateInvokeCount": 3
  },
  "requestPayload": {
    "title": "Viết handler",
    "fail": true
  },
  "responseContext": {
    "statusCode": 200,
    "executedVersion": "$LATEST",
    "functionError": "Unhandled"
  },
  "responsePayload": {
    "errorMessage": "không gửi được thông báo cho 'Viết handler'",
    "errorType": "RuntimeError",
    "requestId": "ea37b1ba-3086-424f-a74a-97f5106dd66f",
    "stackTrace": [
      "  File \"/var/task/handler.py\", line 16, in lambda_handler\n    raise RuntimeError(f\"không gửi được thông báo cho '{event.get('title')}'\")\n"
    ]
  }
}
```

Message của destination có đủ thông tin để điều tra và xử lý lại: `condition: RetriesExhausted` (đã hết lần thử; nếu event quá tuổi sẽ là `EventAgeExceeded`), `approximateInvokeCount: 3`, **event gốc** trong `requestPayload` và **lỗi** trong `responsePayload`. Đây là lý do AWS khuyến nghị destination thay cho **dead-letter queue** (DLQ) kiểu cũ: DLQ cấu hình trên function chỉ nhận event gốc, không có lỗi và không có thông tin về các lần thử.

#### 4. Event source mapping: đọc DynamoDB stream

##### 4.1. Cấu hình

Bảng `todos` đã bật stream từ Bài 33: mỗi thay đổi (thêm, sửa, xoá item) sinh một bản ghi. Function `todo-audit` ghi một dòng log cho mỗi todo mới; todo có chữ `poison` trong tiêu đề thì ném lỗi, giả lập một bản ghi không xử lý được:

```python
"""Bài 42: đọc DynamoDB stream của bảng todos qua event source mapping.

Lambda poll stream, gom bản ghi thành batch rồi gọi function đồng bộ.
Ghi một dòng log cho mỗi todo mới; title chứa "poison" thì ném lỗi
để xem cách Lambda chia đôi batch và gửi bản ghi hỏng tới destination.
"""
import logging

logger = logging.getLogger()


def lambda_handler(event, context):
    records = event["Records"]
    logger.info("batch", extra={"size": len(records)})
    for r in records:
        new = r["dynamodb"].get("NewImage", {})
        title = new.get("title", {}).get("S", "")
        if "poison" in title:
            raise ValueError(f"không xử lý được todo '{title}'")
        logger.info("audit", extra={"event": r["eventName"], "owner": new.get("owner", {}).get("S"),
                                    "title": title, "seq": r["dynamodb"]["SequenceNumber"]})
    return {"processed": len(records)}
```

Event source mapping trong `infra/lambda/stream.tf`:

```hcl
resource "aws_lambda_event_source_mapping" "audit" {
  function_name     = aws_lambda_function.audit.arn
  event_source_arn  = data.aws_dynamodb_table.todos.stream_arn
  starting_position = "LATEST" # chỉ đọc thay đổi từ lúc tạo mapping

  batch_size                         = 10 # tối đa 10 bản ghi mỗi lần gọi
  maximum_batching_window_in_seconds = 5  # hoặc đợi tối đa 5 giây để gom batch

  # Batch lỗi: chia đôi để tìm bản ghi hỏng, thử lại tối đa 2 lần,
  # rồi gửi thông tin bản ghi hỏng tới SQS và đi tiếp
  bisect_batch_on_function_error = true
  maximum_retry_attempts         = 2
  destination_config {
    on_failure {
      destination_arn = aws_sqs_queue.failed.arn
    }
  }

  # Chỉ gọi function cho todo mới (INSERT), bỏ qua MODIFY và REMOVE
  filter_criteria {
    filter {
      pattern = jsonencode({ eventName = ["INSERT"] })
    }
  }
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `starting_position` | Bắt đầu đọc từ đâu: `LATEST` (bản ghi mới) hoặc `TRIM_HORIZON` (bản ghi cũ nhất còn trong stream, tới 24 giờ) | `LATEST` | Cần xử lý cả bản ghi đã có: `TRIM_HORIZON` |
| `batch_size` | Số bản ghi tối đa mỗi lần gọi function | 10 | Xử lý mỗi bản ghi nhanh: tăng để giảm số lần gọi |
| `maximum_batching_window_in_seconds` | Đợi tối đa bao lâu để gom đủ batch | 5 giây | Cần độ trễ thấp: 0 |
| `bisect_batch_on_function_error` | Batch lỗi thì chia đôi và thử từng nửa để khoanh vùng bản ghi hỏng | Bật | Gần như luôn bật với stream |
| `maximum_retry_attempts` | Số lần thử lại một batch lỗi trước khi bỏ qua | 2 | Mặc định là -1 (thử mãi): một bản ghi hỏng sẽ chặn cả shard tới khi bản ghi hết hạn |
| `destination_config.on_failure` | Gửi thông tin batch bị bỏ qua tới SQS, SNS hoặc S3 | SQS | Luôn đặt, nếu không thì bản ghi bị bỏ qua mất dấu |
| `filter_criteria` | Chỉ gọi function cho bản ghi khớp mẫu | `eventName = INSERT` | Bản ghi không khớp không tốn lượt gọi |

Với stream (DynamoDB Streams, Kinesis), bản ghi trong một shard được xử lý **theo thứ tự**. Khi một batch lỗi, Lambda không thể nhảy qua để xử lý bản ghi sau, vì như vậy mất thứ tự. Mặc định nó thử lại batch đó mãi mãi, và cả shard đứng yên. Hai tham số `maximum_retry_attempts` và `bisect_batch_on_function_error` là cách thoát khỏi tình trạng đó.

Execution role của `todo-audit` cần quyền đọc stream (`dynamodb:GetRecords`, `GetShardIterator`, `DescribeStream`, `ListStreams`): Lambda dùng role của function để poll nguồn.

```text
$ aws lambda list-event-source-mappings --function-name todo-audit \
    --query "EventSourceMappings[].{State:State, BatchSize:BatchSize, Window:MaximumBatchingWindowInSeconds, Start:StartingPosition, Bisect:BisectBatchOnFunctionError, Retries:MaximumRetryAttempts, Filter:FilterCriteria.Filters[0].Pattern}"
[
    {
        "State": "Enabled",
        "BatchSize": 10,
        "Window": 5,
        "Start": "LATEST",
        "Bisect": true,
        "Retries": 2,
        "Filter": "{\"eventName\":[\"INSERT\"]}"
    }
]
```

##### 4.2. Bản ghi ghi quá sớm bị bỏ qua

Lần thử đầu, tôi ghi năm todo khoảng 20 giây sau khi Terraform tạo xong mapping. Không có gì xảy ra: log group của `todo-audit` trống, và mapping báo `LastProcessingResult: No records processed`. Một todo ghi thêm khoảng hai phút sau khi tạo mapping thì được xử lý ngay, và năm todo ở mục 4.3 dưới đây được ghi sau đó.

Lý do: mapping ở trạng thái `Enabled` không có nghĩa là đã bắt đầu đọc. Lambda cần vài phút để khởi động bộ poll, và vị trí `LATEST` được xác định lúc bộ poll bắt đầu đọc shard. Mọi thay đổi trước thời điểm đó bị bỏ qua. Khi tạo mapping cho một hệ thống đang chạy, dùng `TRIM_HORIZON` nếu không được bỏ sót bản ghi nào, và chấp nhận xử lý lại các bản ghi cũ (lại một lý do để code idempotent).

##### 4.3. Một bản ghi hỏng trong batch

Ghi năm todo liên tiếp, todo thứ tư là bản ghi hỏng:

```text
$ for t in "Mua sữa" "Gọi điện cho mẹ" "Đọc tài liệu SQS" "poison: dữ liệu hỏng" "Tập thể dục"; do
    curl -s -X POST $U/api/todos -d "{\"title\": \"$t\"}" | jq -c "{id, title}"; done
{"id":"1797247302174-c34f1a","title":"Mua sữa"}
{"id":"1797247302325-adf7df","title":"Gọi điện cho mẹ"}
{"id":"1797247302469-819958","title":"Đọc tài liệu SQS"}
{"id":"1797247302616-b493f1","title":"poison: dữ liệu hỏng"}
{"id":"1797247302754-35a27c","title":"Tập thể dục"}
```

Log của `todo-audit`, rút gọn mỗi dòng còn vài trường:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-audit --start-time $START --query "events[].message" --output text   # rút gọn: chỉ giữ dòng batch, audit, lỗi và vài trường
{"time": "11:21:45", "message": "batch", "size": 5}
{"time": "11:21:45", "message": "audit", "event": "INSERT", "title": "Mua sữa"}
{"time": "11:21:45", "message": "audit", "event": "INSERT", "title": "Gọi điện cho mẹ"}
{"time": "11:21:45", "message": "audit", "event": "INSERT", "title": "Đọc tài liệu SQS"}
{"time": "11:21:45", "level": "ERROR", "errorType": "ValueError", "errorMessage": "không xử lý được todo 'poison: dữ liệu hỏng'"}
{"time": "11:21:46", "message": "batch", "size": 2}
{"time": "11:21:46", "message": "audit", "event": "INSERT", "title": "Mua sữa"}
{"time": "11:21:46", "message": "audit", "event": "INSERT", "title": "Gọi điện cho mẹ"}
{"time": "11:21:46", "message": "batch", "size": 3}
{"time": "11:21:46", "message": "audit", "event": "INSERT", "title": "Đọc tài liệu SQS"}
{"time": "11:21:46", "level": "ERROR", "errorType": "ValueError", "errorMessage": "không xử lý được todo 'poison: dữ liệu hỏng'"}
{"time": "11:21:46", "message": "batch", "size": 1}
{"time": "11:21:46", "message": "audit", "event": "INSERT", "title": "Đọc tài liệu SQS"}
{"time": "11:21:46", "message": "batch", "size": 2}
{"time": "11:21:46", "level": "ERROR", "errorType": "ValueError", "errorMessage": "không xử lý được todo 'poison: dữ liệu hỏng'"}
{"time": "11:21:46", "message": "batch", "size": 1}
{"time": "11:21:46", "level": "ERROR", "errorType": "ValueError", "errorMessage": "không xử lý được todo 'poison: dữ liệu hỏng'"}
{"time": "11:21:46", "message": "batch", "size": 1}
{"time": "11:21:46", "level": "ERROR", "errorType": "ValueError", "errorMessage": "không xử lý được todo 'poison: dữ liệu hỏng'"}
{"time": "11:21:46", "message": "batch", "size": 1}
{"time": "11:21:46", "level": "ERROR", "errorType": "ValueError", "errorMessage": "không xử lý được todo 'poison: dữ liệu hỏng'"}
{"time": "11:21:46", "message": "batch", "size": 1}
{"time": "11:21:46", "message": "audit", "event": "INSERT", "title": "Tập thể dục"}
```

Đọc theo thứ tự:

1. Batch 5 bản ghi: xử lý xong ba todo đầu thì gặp `poison`, function lỗi. Cả batch bị coi là lỗi.
2. Lambda chia đôi: batch 2 bản ghi (`Mua sữa`, `Gọi điện cho mẹ`) chạy thành công; batch 3 bản ghi (`Đọc tài liệu SQS`, `poison`, `Tập thể dục`) lỗi.
3. Batch 3 lại bị chia: `Đọc tài liệu SQS` một mình thành công; batch 2 bản ghi còn lại lỗi, chia tiếp tới khi `poison` đứng một mình.
4. Batch chỉ có `poison` được thử thêm 2 lần (`maximum_retry_attempts = 2`), rồi bị bỏ qua và gửi tới hàng đợi lỗi.
5. `Tập thể dục` được xử lý, shard tiếp tục chạy.

Mọi việc diễn ra trong khoảng một giây. Nhưng để ý: `Mua sữa` và `Gọi điện cho mẹ` được xử lý **hai lần**, `Đọc tài liệu SQS` **ba lần**. Event source mapping bảo đảm **ít nhất một lần** (at-least-once), không bảo đảm đúng một lần. Nếu `todo-audit` ghi lịch sử vào một bảng, nó phải dùng khoá như `SequenceNumber` để không ghi trùng.

Message trong hàng đợi lỗi cho bản ghi bị bỏ qua:

```text
$ aws sqs receive-message --queue-url $QUEUE_URL --query "Messages[0].Body" --output text | jq .
{
  "requestContext": {
    "requestId": "1b87d81a-08b4-43d7-97ad-30cfae392efb",
    "functionArn": "arn:aws:lambda:ap-southeast-1:111122223333:function:todo-audit",
    "condition": "RetryAttemptsExhausted",
    "approximateInvokeCount": 3
  },
  "responseContext": {
    "statusCode": 200,
    "executedVersion": "$LATEST",
    "functionError": "Unhandled"
  },
  "version": "1.0",
  "timestamp": "2026-12-14T11:21:46.932Z",
  "DDBStreamBatchInfo": {
    "shardId": "shardId-00000001797246317336-4f7d98ad",
    "startSequenceNumber": "55300003672683298292937",
    "endSequenceNumber": "55300003672683298292937",
    "approximateArrivalOfFirstRecord": "2026-12-14T11:21:42Z",
    "approximateArrivalOfLastRecord": "2026-12-14T11:21:42Z",
    "batchSize": 1,
    "streamArn": "arn:aws:dynamodb:ap-southeast-1:111122223333:table/todos/stream/2026-12-14T11:05:13.432"
  }
}
```

Khác với destination của lần gọi bất đồng bộ, message này **không chứa nội dung bản ghi**, chỉ có vị trí của nó trong stream (`shardId`, `startSequenceNumber`, `endSequenceNumber`). Muốn xem lại bản ghi, phải đọc stream ở đúng vị trí đó trong vòng 24 giờ (thời gian DynamoDB Streams giữ bản ghi). Với dữ liệu quan trọng, nên để function tự ghi bản ghi lỗi (kèm nội dung) vào một nơi khác trước khi ném lỗi.

Với SQS (Bài 44), cách xử lý lỗi khác hẳn: message lỗi quay lại hàng đợi sau visibility timeout, và DLQ được cấu hình trên chính hàng đợi.

#### 5. Concurrency và throttling

##### 5.1. Giới hạn của tài khoản

Mỗi môi trường thực thi xử lý một request một lúc, nên số request đang chạy cùng lúc bằng số môi trường đang bận: đó là **concurrency**. Mỗi tài khoản có giới hạn concurrency trong mỗi Region, dùng chung cho mọi function. Tài khoản lab của series:

```text
$ aws lambda get-account-settings --query AccountLimit
{
    "TotalCodeSize": 322122547200,
    "CodeSizeUnzipped": 262144000,
    "CodeSizeZipped": 52428800,
    "ConcurrentExecutions": 10,
    "UnreservedConcurrentExecutions": 10
}
$ aws lambda put-function-concurrency --function-name todo-notify --reserved-concurrent-executions 2

aws: [ERROR]: An error occurred (InvalidParameterValueException) when calling the PutFunctionConcurrency operation: Specified ReservedConcurrentExecutions for function decreases account's UnreservedConcurrentExecution below its minimum value of [10].
$ aws service-quotas get-service-quota --service-code lambda --quota-code L-B99A9384 \
    --query "Quota.{Name:QuotaName, Value:Value, Adjustable:Adjustable}"
{
    "Name": "Concurrent executions",
    "Value": 10.0,
    "Adjustable": true
}
$ aws service-quotas get-aws-default-service-quota --service-code lambda --quota-code L-B99A9384 --query Quota.Value
1000.0
```

Giới hạn mặc định của AWS là 1.000, nhưng tài khoản này chỉ có **10**. Tài khoản mới tạo gần đây thường bắt đầu với giới hạn thấp như vậy, và giới hạn tăng dần theo mức sử dụng hoặc khi bạn gửi yêu cầu qua Service Quotas (`Adjustable: true`). Kiểm tra giới hạn này trước khi đưa một ứng dụng Lambda lên tài khoản mới.

Giới hạn 10 còn chặn luôn **reserved concurrency**: Lambda yêu cầu luôn giữ ít nhất 10 concurrency không dành riêng cho function nào (với tài khoản giới hạn 1.000, mức tối thiểu này là 100). Tài khoản chỉ có 10 thì không còn gì để dành riêng.

##### 5.2. Vượt giới hạn

Gửi 200 request tới `/api/burn` (khoảng 1 giây mỗi request ở 256 MB), 30 request song song:

```text
$ seq 200 | xargs -P 30 -I{} curl -s -o /dev/null -w "%{http_code}\n" "$U/api/burn?rounds=200000" | sort | uniq -c
  11 200
 189 429
$ curl -s -i "$U/api/burn?rounds=200000"     # chạy cùng lúc 25 lệnh, đây là một response bị từ chối
HTTP/1.1 429 Too Many Requests
Date: Mon, 14 Dec 2026 11:23:35 GMT
Content-Type: application/json
Content-Length: 87
Connection: keep-alive
x-amzn-RequestId: 7ce1d081-6fe4-42b8-8456-29e037712715
x-amzn-ErrorType: TooManyRequestsException

{"Reason":"ConcurrentInvocationLimitExceeded","Type":"User","message":"Rate Exceeded."}
```

Chỉ 11 request thành công, 189 request nhận **429 Too Many Requests** với lý do `ConcurrentInvocationLimitExceeded`. Metric của function trong khoảng thời gian đó:

```text
$ aws cloudwatch get-metric-data --start-time $START --end-time $END --query "MetricDataResults[].[Label, Values[0]]" --output text \
    --metric-data-queries '[{"Id":"c","Label":"ConcurrentExecutions (Maximum)","MetricStat":{"Metric":{"Namespace":"AWS/Lambda","MetricName":"ConcurrentExecutions","Dimensions":[{"Name":"FunctionName","Value":"todo-api"}]},"Period":300,"Stat":"Maximum"}},
      {"Id":"t","Label":"Throttles (Sum)","MetricStat":{"Metric":{"Namespace":"AWS/Lambda","MetricName":"Throttles","Dimensions":[{"Name":"FunctionName","Value":"todo-api"}]},"Period":300,"Stat":"Sum"}},
      {"Id":"i","Label":"Invocations (Sum)","MetricStat":{"Metric":{"Namespace":"AWS/Lambda","MetricName":"Invocations","Dimensions":[{"Name":"FunctionName","Value":"todo-api"}]},"Period":300,"Stat":"Sum"}}]'
ConcurrentExecutions (Maximum)	10.0
Throttles (Sum)	204.0
Invocations (Sum)	22.0
```

`ConcurrentExecutions` chạm đúng 10, và `Throttles` đếm 204 lần bị từ chối (gồm cả 25 request gửi thêm để lấy response mẫu). Metric này cần vài phút mới đủ: lần đầu tôi đọc chỉ thấy 118.

Lambda xử lý throttling khác nhau theo cách gọi:

- **Đồng bộ**: trả 429 ngay cho người gọi. Client nên retry với thời gian chờ tăng dần (SDK của AWS làm sẵn việc này).
- **Bất đồng bộ**: event nằm trong hàng đợi nội bộ, Lambda tự thử lại tới 6 giờ (hoặc `maximum_event_age_in_seconds`), không mất event.
- **Event source mapping**: bộ poll đọc chậm lại; bản ghi nằm chờ trong queue hay stream.

##### 5.3. Reserved và provisioned concurrency

Hai công cụ điều khiển concurrency của từng function:

| | Reserved concurrency | Provisioned concurrency |
|---|---|---|
| Làm gì | Dành riêng N concurrency cho function, đồng thời là **giới hạn trên** của function đó | Giữ sẵn N môi trường **đã chạy init**, sẵn sàng nhận request |
| Giải quyết vấn đề gì | Function quan trọng không bị function khác chiếm hết concurrency; function gọi database không mở quá N kết nối | Cold start của API cần độ trễ thấp và ổn định |
| Giá | Miễn phí | Tính tiền theo giờ cho số môi trường giữ sẵn, kể cả khi không có request |
| Đặt trên | Function | Một version hoặc alias (không đặt trên `$LATEST`) |
| Đặt bằng 0 | Chặn hoàn toàn function, dùng như công tắc khẩn cấp | Không áp dụng |

Thử đặt provisioned concurrency 1 cho alias `live` (mục 6):

```text
$ aws lambda put-provisioned-concurrency-config --function-name todo-api --qualifier live --provisioned-concurrent-executions 1

aws: [ERROR]: An error occurred (InvalidParameterValueException) when calling the PutProvisionedConcurrencyConfig operation: Specified ConcurrentExecutions for function decreases account's UnreservedConcurrentExecution below its minimum value of [10].
```

Cùng lý do với reserved concurrency: provisioned concurrency cũng được trừ vào phần concurrency chưa dành riêng. Trên tài khoản có giới hạn bình thường, lệnh này thành công và sau vài phút alias có một môi trường luôn ấm; request tới alias không còn dòng `Init Duration`. Provisioned concurrency có thể kết hợp với Application Auto Scaling (giống ECS ở Bài 40) để giữ sẵn nhiều môi trường hơn vào giờ cao điểm.

#### 6. Version và alias

##### 6.1. Publish version

Từ đầu bài 41, mọi lần gọi đều chạy `$LATEST`: phiên bản đang sửa của function. Đổi code là đổi ngay cho mọi người gọi, không có cách quay lại. **Version** giải quyết việc đó: publish một version là chụp lại code và cấu hình hiện tại thành một bản bất biến có số thứ tự. Trong Terraform, `publish = true` publish version mới mỗi khi code hay cấu hình đổi.

**Alias** là một tên trỏ tới version, ví dụ `live`. Client (API Gateway, event source mapping, function khác) gọi alias thay vì gọi version cụ thể. Deploy là đổi version mà alias trỏ tới; rollback là trỏ alias về version cũ. Alias còn chia được traffic giữa hai version, giống canary deployment:

```hcl
resource "aws_lambda_alias" "live" {
  name             = "live"
  function_name    = aws_lambda_function.api.function_name
  function_version = var.live_version != "" ? var.live_version : aws_lambda_function.api.version

  # Chia một phần traffic sang version mới (canary)
  dynamic "routing_config" {
    for_each = var.canary_version != "" ? [1] : []
    content {
      additional_version_weights = { (var.canary_version) = var.canary_weight }
    }
  }
}
```

##### 6.2. Chia 20% traffic cho version mới

Version 1 có `APP_VERSION=l2`. Đổi `app_version` thành `l3` và apply với:

```hcl
live_version   = "1" # Bài 42: giữ alias live ở version 1
canary_version = "2" # Bài 42: version mới nhận 20% traffic
canary_weight  = 0.2
```

```text
$ aws lambda list-versions-by-function --function-name todo-api --query "Versions[].[Version, Environment.Variables.APP_VERSION]" --output text
$LATEST	l3
1	l2
2	l3
$ aws lambda get-alias --function-name todo-api --name live --query "{FunctionVersion:FunctionVersion, RoutingConfig:RoutingConfig}"
{
    "FunctionVersion": "1",
    "RoutingConfig": {
        "AdditionalVersionWeights": {
            "2": 0.2
        }
    }
}
```

Gọi alias 100 lần, đếm version thực sự chạy (`ExecutedVersion` trong kết quả của `invoke`):

```text
$ E='{"rawPath": "/api/info", "requestContext": {"http": {"method": "GET"}}}'
$ for i in $(seq 100); do
    aws lambda invoke --function-name todo-api --qualifier live --payload "$E" --cli-binary-format raw-in-base64-out \
      --query ExecutedVersion --output text out.json
  done | sort | uniq -c
  79 1
  21 2
```

79 lần version 1, 21 lần version 2, sát với tỉ lệ 80/20 đã đặt. Nếu version 2 có lỗi, chỉ khoảng 20% request bị ảnh hưởng, và rollback là xoá `canary_version`. Khi đã yên tâm, đặt `live_version = "2"` và bỏ phần chia traffic. CodeDeploy tự động hoá đúng việc này cho Lambda (chuyển dần 10% mỗi phút, hoặc 10% rồi toàn bộ sau 5 phút, tự rollback khi CloudWatch alarm báo lỗi), và đó là cách SAM triển khai function.

Lưu ý: Function URL của lab gắn với function không kèm qualifier, tức là luôn gọi `$LATEST`. Bài 43 cho API Gateway gọi alias `live`.

#### 7. Lambda trong VPC

##### 7.1. Khi nào cần

Mặc định, function chạy trong mạng do Lambda quản lý: ra được Internet và gọi được mọi API công khai của AWS, nhưng **không** vào được subnet private của bạn. Function cần nói chuyện với RDS, ElastiCache, hay một dịch vụ nội bộ trong VPC thì phải được đặt vào VPC: chọn subnet và security group, Lambda tạo network interface (ENI) trong các subnet đó.

File `infra/lambda/vpc.tf`:

```hcl
resource "aws_security_group" "lambda" {
  count       = var.in_vpc ? 1 : 0
  name        = "todo-lambda-api"
  description = "Lambda todo-api trong VPC"
  vpc_id      = data.aws_vpc.main.id
}

# Function chỉ gọi ra (DynamoDB qua gateway endpoint, HTTPS); không cần luật inbound
resource "aws_vpc_security_group_egress_rule" "lambda_https" {
  count             = var.in_vpc ? 1 : 0
  security_group_id = aws_security_group.lambda[0].id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

# Quyền để Lambda tạo và gắn ENI vào subnet thay cho function
resource "aws_iam_role_policy_attachment" "api_vpc" {
  count      = var.in_vpc ? 1 : 0
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}
```

Và trong `aws_lambda_function.api`:

```hcl
  dynamic "vpc_config" {
    for_each = var.in_vpc ? [1] : []
    content {
      subnet_ids         = data.aws_subnets.private.ids
      security_group_ids = [aws_security_group.lambda[0].id]
    }
  }
```

`AWSLambdaVPCAccessExecutionRole` cho phép Lambda tạo, mô tả và xoá ENI thay cho function. Security group chỉ có luật egress cổng 443: function không nhận kết nối nào, mọi request vẫn tới qua dịch vụ Lambda.

##### 7.2. Trước và sau khi vào VPC

Route `/api/net` thử hai việc: gọi `https://checkip.amazonaws.com` (ra Internet) và Query DynamoDB:

```text
$ curl -s $U/api/net | jq -c .     # function ngoài VPC
{"internet":{"ok":true,"public_ip":"13.214.x.x","ms":171},"dynamodb":{"ok":true,"todos":14,"ms":118}}
```

Ngoài VPC, cả hai đều được. IP public mà function đi ra là một IP của AWS, không phải của bạn. Bật `in_vpc = true`:

```text
$ terraform -chdir=infra/lambda apply
...
aws_iam_role_policy_attachment.api_vpc[0]: Creation complete after 1s 
aws_security_group.lambda[0]: Creation complete after 2s 
aws_vpc_security_group_egress_rule.lambda_https[0]: Creation complete after 0s 
aws_lambda_function.api: Modifications complete after 2m16s 
Apply complete! Resources: 3 added, 1 changed, 0 destroyed.
```

Cập nhật function mất hơn 2 phút: Lambda tạo ENI trong từng subnet trước khi function chạy được trong VPC. Từ năm 2019, Lambda dùng ENI kiểu Hyperplane: các môi trường thực thi cùng subnet và security group dùng chung một ENI, nên số ENI không tăng theo số request:

```text
$ aws ec2 describe-network-interfaces --filters Name=interface-type,Values=lambda \
    --query "NetworkInterfaces[].{Id:NetworkInterfaceId, Subnet:SubnetId, AZ:AvailabilityZone, IP:PrivateIpAddress, Status:Status, Desc:Description}" --output table
----------------------------------------------------------------------------------------------------------------------------------
|                                                    DescribeNetworkInterfaces                                                   |
+-----------------+------------------------------+--------------+------------------------+----------+----------------------------+
|       AZ        |            Desc              |     IP       |          Id            | Status   |          Subnet            |
+-----------------+------------------------------+--------------+------------------------+----------+----------------------------+
|  ap-southeast-1a|  AWS Lambda VPC ENI-todo-api |  10.0.10.59  |  eni-0235aec5730c349b9 |  in-use  |  subnet-01e71865df0527b83  |
|  ap-southeast-1b|  AWS Lambda VPC ENI-todo-api |  10.0.11.223 |  eni-037a0753d0834b628 |  in-use  |  subnet-0f284a9265b64c077  |
+-----------------+------------------------------+--------------+------------------------+----------+----------------------------+
```

Hai ENI, mỗi subnet private một ENI. Gọi lại:

```text
$ curl -s $U/api/net | jq -c .     # function trong subnet private
{"internet":{"ok":false,"error":"TimeoutError","ms":3001},"dynamodb":{"ok":true,"todos":14,"ms":92}}
```

Function **không còn ra được Internet**: subnet private không có route tới Internet Gateway, và IP của ENI là IP private. Nhưng DynamoDB vẫn trả lời trong 92 ms nhờ gateway endpoint DynamoDB mà route table của subnet private đã có từ Bài 32.

Lần đầu thử, request này timeout sau 10 giây thay vì 3 giây: `checkip.amazonaws.com` có nhiều IP, và urllib thử lần lượt từng IP, mỗi IP chờ đủ 3 giây. Tôi phải giới hạn tổng thời gian của cả phép thử. Đây là dạng lỗi hay gặp khi đưa function vào VPC: một lời gọi ra ngoài bị treo âm thầm tới hết timeout của function, thay vì báo lỗi ngay.

Function trong VPC cần gọi ra ngoài thì có hai cách, giống ECS ở Bài 40: **NAT Gateway** (ra Internet và mọi API của AWS), hoặc **VPC endpoint** cho từng dịch vụ AWS cần dùng (Secrets Manager, SQS, SNS...). Chỉ đặt function vào VPC khi nó thật sự cần tài nguyên trong VPC; function chỉ gọi DynamoDB, S3, SQS thì để ngoài VPC đơn giản và rẻ hơn.

#### 8. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** `lab/lambda-42/check-42.sh` kiểm tra cấu hình bất đồng bộ, event source mapping, hàng đợi lỗi, alias, function trong VPC và giới hạn concurrency:

```text
$ bash lab/lambda-42/check-42.sh https://<url-id>.lambda-url.ap-southeast-1.on.aws/
PASS  1. todo-notify: retry 2 lần, lỗi gửi tới SQS
PASS  2. todo-audit đọc stream, chia đôi batch lỗi, chỉ nhận INSERT
PASS  3. hàng đợi lỗi có 2 message (async và stream)
PASS  4. alias live trỏ tới version 2
PASS  5. todo-api trong 2 subnet private: không ra Internet, vẫn gọi được DynamoDB
PASS  6. giới hạn tài khoản 10: không đặt được reserved concurrency
Kết quả: 6 PASS, 0 FAIL
```

Kiểm tra số 6 tự đổi theo giới hạn của tài khoản: nếu tài khoản của bạn có giới hạn 1.000, nó đặt thử reserved concurrency 1 rồi gỡ ra.

**Mức 2, tự làm lại.** Đổi `starting_position` của mapping thành `TRIM_HORIZON`, tạo lại mapping, và xem các todo đã ghi trước đó có được xử lý không. Thêm `on_success` cho `todo-notify` gửi tới cùng hàng đợi, rồi so sánh message thành công với message thất bại.

**Mức 3, trả lời không cần console.** Vì sao `aws lambda invoke` trả `StatusCode: 200` cho một function vừa ném lỗi? Vì sao một bản ghi hỏng có thể làm cả shard của DynamoDB stream ngừng chạy? Function trong subnet private cần đọc một secret trong Secrets Manager: cần thêm gì?

#### 9. Dọn tài nguyên

Bài 43 dùng tiếp `todo-api` và alias `live`, nhưng không cần VPC và không cần hai function phụ. Tôi đặt `in_vpc = false`, bỏ `async.tf`, `stream.tf`, `common.tf` khỏi stack rồi apply một lần. Plan có 1 thay đổi và 14 tài nguyên bị xoá. Kết quả không như mong đợi:

```text
$ terraform -chdir=infra/lambda apply
aws_iam_role_policy_attachment.api_vpc[0]: Destroying...
...
aws_security_group.lambda[0]: Destroying...
aws_security_group.lambda[0]: Still destroying... [10s elapsed]
...
aws_security_group.lambda[0]: Still destroying... [15m30s elapsed]
aws_security_group.lambda[0]: Destruction complete after 16m34s
aws_lambda_function.api: Modifying...
aws_lambda_function.api: Modifications complete after 12s
Apply complete! Resources: 0 added, 1 changed, 14 destroyed.
```

Terraform xoá security group **trước** khi gỡ VPC khỏi function. Security group không xoá được khi còn ENI dùng nó, và ENI của Lambda còn được dùng vì hai lý do:

1. `$LATEST` của `todo-api` vẫn đang ở trong VPC, vì bước sửa function chưa tới lượt.
2. Hai **version đã publish** lúc function ở trong VPC (version 4 và 5) vẫn mang cấu hình VPC đó. Version là bất biến, nên ENI còn được giữ chừng nào các version này còn tồn tại.

Trong lúc Terraform đứng chờ, tôi gỡ VPC khỏi `$LATEST` và xoá hai version đó bằng CLI:

```text
$ aws lambda update-function-configuration --function-name todo-api --vpc-config 'SubnetIds=[],SecurityGroupIds=[]'
$ aws lambda delete-function --function-name todo-api --qualifier 4
$ aws lambda delete-function --function-name todo-api --qualifier 5
```

Vài phút sau, hai ENI biến mất, security group được xoá và Terraform chạy nốt. Cách làm đúng là tách thành hai lần apply: lần đầu chỉ gỡ `vpc_config` khỏi function (giữ security group), xoá các version cũ còn cấu hình VPC; lần sau mới xoá security group. Lambda cần tới 20 phút để thu hồi ENI không còn dùng, nên khi xoá một VPC từng có Lambda, chờ là chuyện bình thường.

Những thứ còn lại cho Bài 43: function `todo-api` (version 1, 2, 3, 6, alias `live` trỏ version 2), layer, bảng `todos` có stream.

#### Tóm tắt

- Lambda có ba cách gọi. Gọi **đồng bộ**: người gọi chờ kết quả và tự retry; `StatusCode: 200` kèm `FunctionError` nghĩa là function đã lỗi. Gọi **bất đồng bộ**: Lambda trả 202, giữ event trong hàng đợi nội bộ, retry tối đa 2 lần với thời gian chờ tăng dần, rồi gửi event lỗi tới destination. **Event source mapping**: Lambda tự poll SQS, Kinesis, DynamoDB Streams và gọi function theo batch.
- Destination khi thất bại chứa cả event gốc lẫn lỗi, nên được khuyến nghị thay cho DLQ của function, vốn chỉ chứa event gốc.
- Với stream, bản ghi trong shard được xử lý theo thứ tự; một bản ghi hỏng chặn cả shard nếu không giới hạn `maximum_retry_attempts`. `bisect_batch_on_function_error` khoanh vùng bản ghi hỏng, destination khi thất bại ghi lại vị trí của nó. Mapping mới với `LATEST` bỏ qua các thay đổi trước khi bộ poll bắt đầu đọc.
- Mọi cách gọi có retry đều có thể chạy một event nhiều lần, nên function phải idempotent.
- Concurrency dùng chung cho cả tài khoản trong mỗi Region. Vượt giới hạn: gọi đồng bộ nhận 429, gọi bất đồng bộ được Lambda giữ lại và thử tiếp, event source mapping đọc chậm lại. Reserved concurrency dành riêng và giới hạn concurrency của một function; provisioned concurrency giữ sẵn môi trường đã init để tránh cold start, và tính tiền theo giờ.
- Version là bản bất biến, alias là tên trỏ tới version và có thể chia traffic giữa hai version; CodeDeploy dùng alias để triển khai dần và tự rollback.
- Function trong VPC nhận ENI trong subnet được chọn, vào được tài nguyên private nhưng mất đường ra Internet. Gọi dịch vụ AWS từ subnet private cần gateway endpoint (S3, DynamoDB), interface endpoint, hoặc NAT Gateway.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Lambda bất đồng bộ lỗi, cần giữ lại event lỗi cùng thông tin lỗi để xử lý sau | Destination khi thất bại (SQS, SNS, EventBridge, Lambda, S3) |
| Lambda xử lý message SQS, message lỗi cần được giữ lại | Redrive policy và DLQ trên chính hàng đợi SQS (không phải trên function) |
| Một bản ghi lỗi làm Lambda đọc Kinesis hay DynamoDB Streams dừng xử lý | `maximum_retry_attempts`, bisect batch, destination khi thất bại |
| Function quan trọng bị throttle vì function khác dùng hết concurrency | Reserved concurrency cho function quan trọng |
| Lambda mở quá nhiều kết nối tới RDS | Reserved concurrency để giới hạn, hoặc RDS Proxy |
| API trên Lambda cần độ trễ thấp ổn định, không có cold start | Provisioned concurrency (có thể kèm auto scaling theo lịch) |
| Triển khai version mới của Lambda cho một phần nhỏ người dùng, tự rollback khi lỗi | Alias với traffic shifting, CodeDeploy (canary hoặc linear) |
| Lambda cần truy cập RDS trong subnet private | Đặt Lambda vào VPC (subnet và security group) |
| Lambda trong VPC không gọi được API bên ngoài hoặc dịch vụ AWS | NAT Gateway, hoặc VPC endpoint cho dịch vụ AWS |
| Lambda bị lỗi 429 `TooManyRequestsException` | Throttling do giới hạn concurrency; xin tăng quota, retry với backoff |

#### Câu hỏi ôn tập

**1.** Một ứng dụng gọi Lambda bằng SDK, kiểm tra status code 200 rồi coi như thành công. Vì sao cách kiểm tra này sai?

<details markdown="1"><summary>Đáp án</summary>
Status code 200 chỉ nghĩa là Lambda đã gọi được function. Khi function ném lỗi, response vẫn có status 200, kèm trường `FunctionError` (ví dụ `Unhandled`) và payload chứa loại lỗi, thông báo lỗi. Ứng dụng phải kiểm tra `FunctionError`. Mục 2 của bài cho thấy điều này với `todo-notify`.
</details>

**2.** Function xử lý ảnh được S3 gọi bất đồng bộ. Một số ảnh hỏng làm function lỗi. Nhóm vận hành muốn giữ lại event của những ảnh đó cùng thông báo lỗi để xem lại. Nên cấu hình gì?

<details markdown="1"><summary>Đáp án</summary>
Cấu hình destination khi thất bại cho function (một hàng đợi SQS hoặc topic SNS). Sau khi hết số lần retry (tối đa 2), Lambda gửi một message chứa event gốc trong `requestPayload` và lỗi trong `responsePayload`. DLQ của function chỉ giữ event gốc, không có lỗi. Có thể giảm `maximum_retry_attempts` nếu biết chắc ảnh hỏng thì thử lại cũng vô ích.
</details>

**3.** Function đọc Kinesis Data Streams bị lỗi ở một bản ghi; sau nhiều giờ, các bản ghi mới trong shard đó vẫn chưa được xử lý. Nguyên nhân và cách khắc phục?

<details markdown="1"><summary>Đáp án</summary>
Với stream, Lambda xử lý bản ghi theo thứ tự trong mỗi shard và mặc định retry batch lỗi tới khi bản ghi hết hạn. Bản ghi hỏng chặn cả shard. Khắc phục: đặt `maximum_retry_attempts` (và/hoặc `maximum_record_age_in_seconds`), bật bisect batch để tách bản ghi hỏng khỏi bản ghi tốt, và đặt destination khi thất bại để ghi lại vị trí bản ghi bị bỏ qua. Function có thể trả về `batchItemFailures` để báo chính xác bản ghi nào lỗi.
</details>

**4.** Một công ty có function xử lý thanh toán và nhiều function báo cáo chạy theo lịch. Vào cuối tháng, các function báo cáo chạy cùng lúc và function thanh toán bị throttle. Giải pháp ít thay đổi nhất là gì?

<details markdown="1"><summary>Đáp án</summary>
Đặt reserved concurrency cho function thanh toán: phần concurrency đó được dành riêng, function khác không dùng được. Có thể đặt thêm reserved concurrency nhỏ cho các function báo cáo để giới hạn chúng. Provisioned concurrency giải quyết cold start, không giải quyết việc bị function khác chiếm concurrency.
</details>

**5.** Function cần đọc dữ liệu từ một instance RDS trong subnet private và gọi một API thanh toán bên ngoài. Sau khi đặt function vào subnet private, việc đọc RDS chạy được nhưng gọi API bên ngoài bị timeout. Cần thêm gì?

<details markdown="1"><summary>Đáp án</summary>
Function trong VPC đi ra qua ENI có IP private, theo route table của subnet. Subnet private không có route ra Internet, nên cần một NAT Gateway trong subnet public và route `0.0.0.0/0` tới NAT trong route table của subnet private. Gắn IP public hay Internet Gateway trực tiếp cho Lambda không có tác dụng. Nếu chỉ cần gọi dịch vụ AWS thì có thể dùng VPC endpoint thay cho NAT.
</details>

Bài 43 đặt API Gateway trước `todo-api`: so sánh HTTP API và REST API, stage, authorizer dùng JWT của Cognito, throttling và custom domain.
