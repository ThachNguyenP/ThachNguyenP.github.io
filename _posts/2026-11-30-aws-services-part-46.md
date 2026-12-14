---
layout: post
title:  "375. AWS cho backend developer (Bài 46: Step Functions, Kinesis và các dịch vụ dữ liệu cho đề thi: Firehose, Glue, Athena, Redshift, EMR, OpenSearch)."
date:   2026-11-30 15:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Step Functions, Kinesis, Athena, Glue, Serverless, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 46
---
Bài 45 phát sự kiện để nhiều bên tự phản ứng, không bên nào biết bên nào. Cách đó hợp với các việc độc lập, nhưng không hợp khi các bước phụ thuộc nhau: đọc todo, nếu không có thì dừng, nếu gấp thì báo ngay, nếu không thì chờ rồi báo, bước nào lỗi thì thử lại. Viết tất cả logic đó trong một Lambda làm function dài, khó theo dõi, và bị giới hạn 15 phút. **AWS Step Functions** mô tả quy trình nhiều bước thành một **state machine**, chạy từng bước, lưu lại lịch sử, và lo retry, xử lý lỗi.

Nửa sau của bài chuyển sang dữ liệu: **Kinesis Data Streams** nhận luồng sự kiện liên tục, **Firehose** gom chúng vào S3, **Glue** tạo bảng từ dữ liệu đó, và **Athena** truy vấn bằng SQL mà không cần server. Cuối bài là các dịch vụ dữ liệu còn lại (Redshift, EMR, OpenSearch...) ở mức đủ để chọn đúng dịch vụ trong đề thi.

> **Trong bài này**
> - **Bạn sẽ làm được:** viết state machine với Task, Choice, Wait, Succeed, Fail; gọi thẳng DynamoDB và SQS từ Step Functions; dùng Retry, Catch và biết loại lỗi nào không bắt được; phân biệt Standard và Express workflow; ghi và đọc Kinesis Data Stream; đưa dữ liệu vào S3 bằng Firehose; tạo bảng bằng Glue crawler và truy vấn bằng Athena; chọn dịch vụ dữ liệu theo yêu cầu của đề.
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** dưới 0,1 USD: Kinesis 0,0184 USD mỗi shard-giờ trong khoảng 15 phút, Glue crawler chạy khoảng 40 giây (tính theo DPU-giờ, tối thiểu 10 phút), Athena 5 USD mỗi TB quét, Step Functions 0,025 USD cho 1.000 state transition.
> - **Cần có:** bảng `todos` và hàng đợi `todo-email` với worker của Bài 44.
> - **Đề thi SAA-C03:** đề hay hỏi: điều phối nhiều bước bằng Step Functions, Standard và Express, Kinesis Data Streams và Firehose khác nhau thế nào, phân tích dữ liệu trên S3 bằng Athena, chọn giữa Redshift, EMR, OpenSearch, Glue, QuickSight.

> **Thuật ngữ trong bài**
> - **State machine, state**: quy trình được mô tả bằng JSON (Amazon States Language); mỗi bước là một state.
> - **Execution**: một lần chạy state machine với một input.
> - **Service integration**: state Task gọi thẳng API của dịch vụ AWS (DynamoDB, SQS, ECS...) mà không cần Lambda.
> - **Shard**: đơn vị dung lượng của Kinesis Data Stream: ghi 1 MB/s hoặc 1.000 bản ghi/s, đọc 2 MB/s.
> - **Partition key**: khoá quyết định bản ghi vào shard nào; các bản ghi cùng khoá vào cùng shard và giữ thứ tự.
> - **Data Catalog**: nơi Glue lưu định nghĩa bảng (cột, kiểu, vị trí trên S3), dùng chung cho Athena, EMR, Redshift Spectrum.

#### 1. Step Functions

##### 1.1. Các loại state

| State | Làm gì |
|---|---|
| `Task` | Làm một việc: gọi Lambda, gọi API của dịch vụ AWS, chạy ECS task, chờ người duyệt |
| `Choice` | Rẽ nhánh theo điều kiện trên dữ liệu |
| `Wait` | Chờ một khoảng thời gian hoặc tới một thời điểm |
| `Parallel` | Chạy nhiều nhánh cùng lúc, chờ tất cả xong |
| `Map` | Chạy cùng một chuỗi bước cho từng phần tử của một mảng (distributed map: hàng triệu object trên S3) |
| `Pass` | Chuyển hoặc đổi dữ liệu, không làm gì khác |
| `Succeed`, `Fail` | Kết thúc execution thành công hoặc thất bại với mã lỗi |

| | Standard | Express |
|---|---|---|
| Thời gian chạy tối đa | 1 năm | 5 phút |
| Bảo đảm | Chạy đúng một lần mỗi bước | Ít nhất một lần (async) hoặc nhiều nhất một lần (sync) |
| Lịch sử | Lưu 90 ngày, xem từng bước trong console | Chỉ qua CloudWatch Logs |
| Giá (Singapore) | 0,025 USD cho 1.000 state transition | 1 USD mỗi triệu execution + thời gian chạy theo GB-giây |
| Dùng khi | Quy trình nghiệp vụ dài, cần chờ người, cần audit | Xử lý sự kiện khối lượng lớn, ngắn: IoT, biến đổi dữ liệu streaming |

##### 1.2. State machine `todo-process`

Quy trình: đọc todo trong DynamoDB; không có thì kết thúc với lỗi `TodoNotFound`; việc gấp thì gửi ngay message vào `todo-email` (worker của Bài 44 gửi email); việc thường thì chờ 10 giây rồi gửi. Stack mới `infra/data`, file `workflow.tf`:

```hcl
resource "aws_sfn_state_machine" "process" {
  name     = "todo-process"
  type     = "STANDARD"
  role_arn = aws_iam_role.sfn.arn

  definition = jsonencode({
    Comment = "Bài 46: đọc todo, việc gấp thì báo ngay, việc thường thì chờ rồi báo"
    StartAt = "LoadTodo"
    States = {
      LoadTodo = {
        Type     = "Task"
        Resource = "arn:aws:states:::dynamodb:getItem"
        Parameters = {
          TableName = data.aws_dynamodb_table.todos.name
          Key = {
            owner   = { "S.$" = "$.owner" }
            todo_id = { "S.$" = "$.todo_id" }
          }
        }
        # Giữ cả response; không có item thì response không có trường Item
        ResultPath = "$.found"
        Retry = [{
          ErrorEquals     = ["DynamoDB.ProvisionedThroughputExceededException", "DynamoDB.InternalServerErrorException"]
          IntervalSeconds = 1
          MaxAttempts     = 3
          BackoffRate     = 2
        }]
        Catch = [{
          ErrorEquals = ["States.ALL"] # lỗi của task: AccessDenied, hết lần retry...
          ResultPath  = "$.error"
          Next        = "TodoNotFound"
        }]
        Next = "TodoExists"
      }
      TodoExists = {
        Type = "Choice"
        Choices = [{
          Variable  = "$.found.Item"
          IsPresent = false
          Next      = "TodoNotFound"
        }]
        Default = "IsUrgent"
      }
      IsUrgent = {
        Type = "Choice"
        Choices = [{
          Variable     = "$.priority"
          StringEquals = "high"
          Next         = "Notify"
        }]
        Default = "WaitABit"
      }
      WaitABit = {
        Type    = "Wait"
        Seconds = 10
        Next    = "Notify"
      }
      Notify = {
        Type     = "Task"
        Resource = "arn:aws:states:::sqs:sendMessage"
        Parameters = {
          QueueUrl = data.aws_sqs_queue.email.url
          MessageBody = {
            todo    = { "id.$" = "$.todo_id", "title.$" = "$.found.Item.title.S", created_at = 0 }
            "email.$" = "$.email"
          }
        }
        ResultSelector = { "sqs_message_id.$" = "$.MessageId" }
        ResultPath     = "$.notify"
        Next           = "Done"
      }
      Done = { Type = "Succeed" }
      TodoNotFound = {
        Type  = "Fail"
        Error = "TodoNotFound"
        Cause = "Không tìm thấy todo với owner và todo_id đã cho"
      }
    }
  })

  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.sfn.arn}:*"
    include_execution_data = true
    level                  = "ERROR"
  }
}
```

Hai Task gọi thẳng DynamoDB (`arn:aws:states:::dynamodb:getItem`) và SQS (`arn:aws:states:::sqs:sendMessage`) qua **service integration**, không cần Lambda ở giữa: ít code, ít chi phí, ít chỗ lỗi. Role `todo-sfn` chỉ có `dynamodb:GetItem` trên bảng và `sqs:SendMessage` trên hàng đợi. Các trường `"S.$" = "$.owner"` dùng **JSONPath**: hậu tố `.$` nghĩa là giá trị lấy từ input của state. `ResultPath` quyết định kết quả của Task được ghép vào chỗ nào trong dữ liệu.

| Trường | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `type` | `STANDARD` hay `EXPRESS` | `STANDARD` | Hàng nghìn execution ngắn mỗi giây: `EXPRESS` |
| `Retry` | Thử lại khi gặp lỗi khớp `ErrorEquals`, với `IntervalSeconds`, `BackoffRate`, `MaxAttempts` | Lỗi throttling và lỗi nội bộ của DynamoDB, 3 lần | Thêm `JitterStrategy = FULL` khi nhiều execution cùng retry |
| `Catch` | Khi hết retry, chuyển sang state khác thay vì làm execution thất bại | `States.ALL` tới `TodoNotFound` | Mỗi loại lỗi một nhánh xử lý riêng |
| `logging_configuration.level` | Ghi gì vào CloudWatch Logs | `ERROR` | Express workflow cần `ALL` để có lịch sử |

##### 1.3. Lần chạy đầu: một lỗi không bắt được

Phiên bản đầu tiên của `LoadTodo` dùng `ResultSelector` để lấy luôn tiêu đề (`"title.$" = "$.Item.title.S"`) và trông chờ `Catch` xử lý trường hợp không tìm thấy todo. Chạy ba execution:

```text
$ SM=$(terraform -chdir=infra/data output -raw state_machine_arn)
$ O=<sub của Lan>
$ aws stepfunctions start-execution --state-machine-arn $SM --name urgent-1 \
    --input '{"owner": "'$O'", "todo_id": "1797249865717-da4802", "priority": "high", "email": "lan@example.com"}' --query startDate
2026-12-14T19:29:40.316000+07:00
$ aws stepfunctions start-execution --state-machine-arn $SM --name normal-1 \
    --input '{"owner": "'$O'", "todo_id": "1797249866169-2702b1", "priority": "normal", "email": "lan@example.com"}' --query startDate
2026-12-14T19:29:40.699000+07:00
$ aws stepfunctions start-execution --state-machine-arn $SM --name missing-1 \
    --input '{"owner": "'$O'", "todo_id": "khong-ton-tai", "priority": "high", "email": "lan@example.com"}' --query startDate
2026-12-14T19:29:41.101000+07:00
```

```text
$ aws stepfunctions list-executions --state-machine-arn $SM --query "executions[].{Name:name, Status:status, Start:startDate, Stop:stopDate}" --output table
----------------------------------------------------------------------------------------------------
|                                          ListExecutions                                          |
+-----------+------------------------------------+------------+------------------------------------+
|   Name    |               Start                |  Status    |               Stop                 |
+-----------+------------------------------------+------------+------------------------------------+
|  normal-1 |  2026-12-14T19:29:40.699000+07:00  |  SUCCEEDED |  2026-12-14T19:29:51.029000+07:00  |
|  missing-1|  2026-12-14T19:29:41.101000+07:00  |  FAILED    |  2026-12-14T19:29:41.243000+07:00  |
|  urgent-1 |  2026-12-14T19:29:40.316000+07:00  |  SUCCEEDED |  2026-12-14T19:29:40.584000+07:00  |
+-----------+------------------------------------+------------+------------------------------------+
$ aws stepfunctions get-execution-history --execution-arn $SM_EXEC/urgent-1 --query "events[].[id, type, stateEnteredEventDetails.name]" --output text
1	ExecutionStarted	None
2	TaskStateEntered	LoadTodo
3	TaskScheduled	None
4	TaskStarted	None
5	TaskSucceeded	None
6	TaskStateExited	None
7	ChoiceStateEntered	IsUrgent
8	ChoiceStateExited	None
9	TaskStateEntered	Notify
10	TaskScheduled	None
11	TaskStarted	None
12	TaskSucceeded	None
13	TaskStateExited	None
14	SucceedStateEntered	Done
15	SucceedStateExited	None
16	ExecutionSucceeded	None
$ aws stepfunctions get-execution-history --execution-arn $SM_EXEC/normal-1 --query "events[].[id, type, stateEnteredEventDetails.name]" --output text
1	ExecutionStarted	None
2	TaskStateEntered	LoadTodo
3	TaskScheduled	None
4	TaskStarted	None
5	TaskSucceeded	None
6	TaskStateExited	None
7	ChoiceStateEntered	IsUrgent
8	ChoiceStateExited	None
9	WaitStateEntered	WaitABit
10	WaitStateExited	None
11	TaskStateEntered	Notify
12	TaskScheduled	None
13	TaskStarted	None
14	TaskSucceeded	None
15	TaskStateExited	None
16	SucceedStateEntered	Done
17	SucceedStateExited	None
18	ExecutionSucceeded	None
$ aws stepfunctions get-execution-history --execution-arn $SM_EXEC/missing-1 --query "events[].[id, type, stateEnteredEventDetails.name]" --output text
1	ExecutionStarted	None
2	TaskStateEntered	LoadTodo
3	TaskScheduled	None
4	TaskStarted	None
5	TaskSucceeded	None
6	ExecutionFailed	None
$ aws stepfunctions describe-execution --execution-arn $SM_EXEC/urgent-1 --query output --output text | jq .
{
  "owner": "<sub>",
  "todo_id": "1797249865717-da4802",
  "priority": "high",
  "email": "lan@example.com",
  "todo": {
    "title": "Đặt lịch khám răng"
  },
  "notify": {
    "sqs_message_id": "6744461a-c1ba-4f2d-a1c4-1476e7c8685a"
  }
}
$ aws stepfunctions describe-execution --execution-arn $SM_EXEC/missing-1 --query "{status:status, error:error, cause:cause}"
{
    "status": "FAILED",
    "error": "States.Runtime",
    "cause": "An error occurred while executing the state 'LoadTodo' (entered at the event id #2). The JSONPath '$.Item.title.S' specified for the field 'title.$' could not be found in the input '{\"SdkHttpMetadata\":{\"AllHttpHeaders\":{\"Server\":[\"Server\"],\"x-amzn-requestid\":[\"8539CBL4VSSTF9VLJKOG000KLFVV4KQNSO5AEMVJF66Q9ASUAAJG\"],\"Connection\":[\"keep-alive\"],\"x-amz-crc32\":[\"2745614147\"],\"Content-Length\":[\"2\"],\"Date\":[\"Mon, 14 Dec 2026 12:29:41 GMT\"],\"Content-Type\":[\"application/x-amz-json-1.0\"]},\"HttpHeaders\":{\"Connection\":\"keep-alive\",\"Content-Length\":\"2\",\"Content-Type\":\"application/x-amz-json-1.0\",\"Date\":\"Mon, 14 Dec 2026 12:29:41 GMT\",\"Server\":\"Server\",\"x-amz-crc32\":\"2745614147\",\"x-amzn-requestid\":\"8539CBL4VSSTF9VLJKOG000KLFVV4KQNSO5AEMVJF66Q9ASUAAJG\"},\"HttpStatusCode\":200},\"SdkResponseMetadata\":{\"RequestId\":\"8539CBL4VSSTF9VLJKOG000KLFVV4KQNSO5AEMVJF66Q9ASUAAJG\"}}'"
}
```

- `urgent-1` đi qua `LoadTodo`, `IsUrgent`, `Notify`, `Done` trong khoảng 0,3 giây. Output là input ban đầu, thêm `todo` và `notify` tại các `ResultPath`.
- `normal-1` có thêm `WaitStateEntered`, `WaitStateExited`: chờ đúng 10 giây (bắt đầu 19:29:40.7, kết thúc 19:29:51.0).
- `missing-1` **không** đi vào `TodoNotFound` như thiết kế. `GetItem` không tìm thấy item thì vẫn thành công (`TaskSucceeded`), chỉ là response không có trường `Item`. Khi đó `ResultSelector` tìm `$.Item.title.S` không thấy và gây lỗi **`States.Runtime`**. Loại lỗi này **không bị `Catch` bắt**, kể cả với `States.ALL`, nên execution thất bại ngay.

Tài liệu của Step Functions ghi rõ `States.ALL` không bắt `States.Runtime` và `States.DataLimitExceeded`. Lỗi dữ liệu kiểu này phải được tránh bằng thiết kế, không xử lý bằng `Catch`. Phiên bản sửa (đoạn Terraform ở mục 1.2) giữ cả response của `GetItem` vào `$.found`, rồi thêm một Choice state kiểm tra `$.found.Item` có tồn tại không (`IsPresent = false`):

```text
$ aws stepfunctions start-execution --state-machine-arn $SM --name missing-2 --input '{... "todo_id": "khong-ton-tai" ...}'
$ aws stepfunctions start-execution --state-machine-arn $SM --name urgent-2 --input '{... "todo_id": "1797249865717-da4802", "priority": "high" ...}'
$ aws stepfunctions get-execution-history --execution-arn $SM_EXEC/missing-2 --query "events[].[id, type, stateEnteredEventDetails.name]" --output text
1	ExecutionStarted	None
2	TaskStateEntered	LoadTodo
3	TaskScheduled	None
4	TaskStarted	None
5	TaskSucceeded	None
6	TaskStateExited	None
7	ChoiceStateEntered	TodoExists
8	ChoiceStateExited	None
9	FailStateEntered	TodoNotFound
10	ExecutionFailed	None
$ aws stepfunctions describe-execution --execution-arn $SM_EXEC/missing-2 --query "{status:status, error:error, cause:cause}"
{
    "status": "FAILED",
    "error": "TodoNotFound",
    "cause": "Không tìm thấy todo với owner và todo_id đã cho"
}
$ aws stepfunctions describe-execution --execution-arn $SM_EXEC/urgent-2 --query output --output text | jq -c "{todo_id, title: .found.Item.title.S, http: .found.SdkHttpMetadata.HttpStatusCode, notify}"
{"todo_id":"1797249865717-da4802","title":"Đặt lịch khám răng","http":200,"notify":{"sqs_message_id":"54c82fb2-c3be-46d0-8270-8f3866e88fb0"}}
```

`missing-2` giờ đi `LoadTodo`, `TodoExists`, `TodoNotFound` và thất bại với đúng mã lỗi `TodoNotFound`; `urgent-2` vẫn thành công. Output của `urgent-2` chứa cả metadata HTTP của DynamoDB (`SdkHttpMetadata`), phình to theo từng bước. Giới hạn dữ liệu giữa các state là 256 KB, nên với quy trình dài nên dùng `ResultSelector` hay `OutputPath` để chỉ giữ phần cần, sau khi đã kiểm tra dữ liệu tồn tại.

![Graph view của execution normal-1: LoadTodo, IsUrgent, nhánh Default sang WaitABit, rồi Notify và Done đều thành công; bảng bên phải hiện input của state WaitABit](/assets/images/post_375/console-01-execution-graph.jpg)

Trang execution trong console còn cho biết execution `normal-1` có **7 state transition**. Đó là đơn vị tính tiền của Standard workflow: 1 triệu execution như vậy tốn khoảng 7 triệu × 0,025 USD / 1.000 = 175 USD. Với khối lượng lớn và mỗi execution ngắn, Express workflow rẻ hơn nhiều.

##### 1.4. Các mẫu tích hợp

- **Request Response** (lab dùng mẫu này): gọi API rồi đi tiếp ngay.
- **Run a Job** (`.sync`): chạy ECS task, Glue job, Batch job... và chờ job xong mới đi tiếp.
- **Wait for Callback** (`.waitForTaskToken`): gửi một task token ra ngoài (ví dụ email cho người duyệt), execution dừng cho tới khi có bên gọi `SendTaskSuccess` với token đó. Đây là cách làm quy trình có người duyệt, có thể chờ tới 1 năm.

#### 2. Kinesis Data Streams

##### 2.1. Khái niệm

Kinesis Data Streams nhận một luồng bản ghi liên tục (click, log, sự kiện IoT, thay đổi dữ liệu) và giữ chúng từ 24 giờ tới 365 ngày. Nhiều consumer đọc **cùng một** dữ liệu độc lập với nhau, mỗi consumer tự giữ vị trí đọc, và có thể đọc lại từ đầu. Đó là khác biệt chính với SQS, nơi mỗi message chỉ cho một consumer và bị xoá sau khi xử lý.

| | SQS | Kinesis Data Streams |
|---|---|---|
| Ai đọc | Mỗi message một consumer | Nhiều consumer đọc cùng dữ liệu |
| Sau khi đọc | Consumer xoá message | Bản ghi vẫn còn tới hết thời gian giữ, đọc lại được |
| Thứ tự | Không (standard) hoặc theo group (FIFO) | Theo partition key trong mỗi shard |
| Dung lượng | Tự co giãn | Theo số shard (provisioned) hoặc tự co giãn (on-demand) |
| Dùng khi | Hàng đợi việc | Phân tích thời gian thực, nhiều hệ thống cùng xử lý một luồng |

Stack `infra/data` tạo stream 1 shard ở chế độ provisioned (0,0184 USD mỗi shard-giờ ở Singapore). Chế độ on-demand tự co giãn nhưng tính 0,049 USD mỗi stream-giờ cộng phí theo dữ liệu, đắt hơn khi lưu lượng nhỏ và đều.

```hcl
resource "aws_kinesis_stream" "events" {
  count            = var.streaming ? 1 : 0
  name             = "todo-events"
  retention_period = 24 # giờ, mặc định và rẻ nhất

  # Provisioned 1 shard: rẻ hơn on-demand khi lưu lượng nhỏ và đều
  stream_mode_details {
    stream_mode = "PROVISIONED"
  }
  shard_count = 1
}
```

##### 2.2. Ghi và đọc

300 sự kiện của ba người dùng, partition key là tên người dùng, mỗi bản ghi kết thúc bằng một dòng mới để Firehose ghi ra file dạng JSON Lines:

```text
$ aws kinesis describe-stream-summary --stream-name todo-events --query "StreamDescriptionSummary.{Status:StreamStatus, Mode:StreamModeDetails.StreamMode, Shards:OpenShardCount, RetentionHours:RetentionPeriodHours}"
{
    "Status": "ACTIVE",
    "Mode": "PROVISIONED",
    "Shards": 1,
    "RetentionHours": 24
}
$ jq -c ".Records[0]" batch0.json
{"Data":"{\"event\": \"done\", \"owner\": \"lan\", \"title\": \"Mua sữa\", \"seq\": 0}\n","PartitionKey":"lan"}
$ aws kinesis put-records --cli-input-json file://batch0.json --cli-binary-format raw-in-base64-out --query "{Failed:FailedRecordCount, First:Records[0]}"
{
    "Failed": 0,
    "First": {
        "SequenceNumber": "49681138070071215215383347972099401635095608777416638466",
        "ShardId": "shardId-000000000000"
    }
}
$ aws kinesis put-records --cli-input-json file://batch1.json --cli-binary-format raw-in-base64-out --query "{Failed:FailedRecordCount, First:Records[0]}"
{
    "Failed": 0,
    "First": {
        "SequenceNumber": "49681138070071215215383347972411304496556183104490831874",
        "ShardId": "shardId-000000000000"
    }
}
$ aws kinesis put-records --cli-input-json file://batch2.json --cli-binary-format raw-in-base64-out --query "{Failed:FailedRecordCount, First:Records[0]}"
{
    "Failed": 0,
    "First": {
        "SequenceNumber": "49681138070071215215383347972769146539162113408923336706",
        "ShardId": "shardId-000000000000"
    }
}
```

`put-records` ghi tối đa 500 bản ghi mỗi lệnh; `FailedRecordCount` cho biết bao nhiêu bản ghi bị từ chối (thường do vượt dung lượng shard), và producer phải tự gửi lại những bản ghi đó. Mỗi bản ghi nhận một **sequence number** tăng dần trong shard. Đọc từ đầu shard:

```text
$ IT=$(aws kinesis get-shard-iterator --stream-name todo-events --shard-id shardId-000000000000 --shard-iterator-type TRIM_HORIZON --query ShardIterator --output text)
$ aws kinesis get-records --shard-iterator $IT --limit 4 --query "{Records: Records[].{Seq: SequenceNumber, Key: PartitionKey, Data: Data}, MillisBehindLatest: MillisBehindLatest}" --output json | jq ".Records[].Data |= (@base64d | rtrimstr(\"\\n\"))"
{
  "Records": [
    {
      "Seq": "49681138070071215215383347972099401635095608777416638466",
      "Key": "lan",
      "Data": "{\"event\": \"done\", \"owner\": \"lan\", \"title\": \"Mua sữa\", \"seq\": 0}"
    },
    {
      "Seq": "49681138070071215215383347972100610560915223406591344642",
      "Key": "an",
      "Data": "{\"event\": \"deleted\", \"owner\": \"an\", \"title\": \"Đọc sách\", \"seq\": 1}"
    },
    {
      "Seq": "49681138070071215215383347972101819486734838035766050818",
      "Key": "an",
      "Data": "{\"event\": \"done\", \"owner\": \"an\", \"title\": \"Đọc sách\", \"seq\": 2}"
    },
    {
      "Seq": "49681138070071215215383347972103028412554452664940756994",
      "Key": "an",
      "Data": "{\"event\": \"done\", \"owner\": \"an\", \"title\": \"Mua sữa\", \"seq\": 3}"
    }
  ],
  "MillisBehindLatest": 6000
}
```

Consumer tự quản lý **shard iterator** (vị trí đọc): `TRIM_HORIZON` là bản ghi cũ nhất còn giữ, `LATEST` là bản ghi mới, hoặc một sequence number, một thời điểm cụ thể. `MillisBehindLatest` cho biết consumer chậm hơn đầu stream bao lâu, metric quan trọng nhất khi vận hành. Trong thực tế ít ai gọi `get-records` trực tiếp: Lambda event source mapping (Bài 42), Kinesis Client Library, Firehose hay Managed Service for Apache Flink làm việc đó.

Mỗi shard cho mọi consumer cộng lại đọc 2 MB/s. Nhiều consumer cùng đọc một stream nên dùng **enhanced fan-out**: mỗi consumer có riêng 2 MB/s mỗi shard, dữ liệu được đẩy tới thay vì phải poll.

#### 3. Firehose: đưa luồng dữ liệu vào S3

**Amazon Data Firehose** (trước đây là Kinesis Data Firehose) nhận dữ liệu từ producer hoặc từ một Kinesis stream, gom thành từng đợt rồi ghi vào S3, Redshift, OpenSearch, Splunk, Snowflake, Iceberg table hay HTTP endpoint. Không có shard, không cần code consumer; có thể biến đổi bản ghi bằng Lambda và chuyển JSON sang Parquet trước khi ghi.

```hcl
resource "aws_kinesis_firehose_delivery_stream" "to_s3" {
  count       = var.streaming ? 1 : 0
  name        = "todo-events-to-s3"
  destination = "extended_s3"

  kinesis_source_configuration {
    kinesis_stream_arn = aws_kinesis_stream.events[0].arn
    role_arn           = aws_iam_role.firehose[0].arn
  }

  extended_s3_configuration {
    role_arn            = aws_iam_role.firehose[0].arn
    bucket_arn          = aws_s3_bucket.analytics[0].arn
    prefix              = "events/dt=!{timestamp:yyyy-MM-dd}/"
    error_output_prefix = "errors/!{firehose:error-output-type}/"
    buffering_interval  = 60 # giây: gom tối đa 60 giây
    buffering_size      = 1  # MB: hoặc đủ 1 MB thì ghi một file
    compression_format  = "GZIP"
  }

  depends_on = [aws_iam_role_policy.firehose]
}
```

Firehose ghi file khi đủ 1 MB **hoặc** sau 60 giây, tuỳ điều kiện nào tới trước. Vì vậy Firehose là **gần thời gian thực** (near real-time), không phải thời gian thực như Kinesis Data Streams. Prefix `events/dt=!{timestamp:yyyy-MM-dd}/` tạo thư mục theo ngày theo kiểu `khoá=giá trị`, để Athena hiểu đó là partition.

```text
$ aws s3 ls s3://$BUCKET/events/ --recursive
2026-12-14 19:33:30       1662 events/dt=2026-12-14/todo-events-to-s3-1-2026-12-14-12-32-29-6fdbe992-3f5d-4828-8faf-71b7fb9a5274.gz
$ aws s3 cp s3://$BUCKET/events/dt=2026-12-14/todo-events-to-s3-1-....gz - | gunzip | wc -l
300
$ aws s3 cp s3://$BUCKET/events/dt=2026-12-14/todo-events-to-s3-1-....gz - | gunzip | head -2
{"event": "done", "owner": "lan", "title": "Mua sữa", "seq": 0}
{"event": "deleted", "owner": "an", "title": "Đọc sách", "seq": 1}
```

Khoảng 1 phút sau khi ghi vào stream, Firehose ghi một file gzip 1.662 byte chứa đủ 300 dòng.

#### 4. Glue và Athena: SQL trên S3

**Athena** chạy câu SQL trực tiếp trên file trong S3, không có server, tính tiền theo lượng dữ liệu quét (5 USD mỗi TB). Athena cần biết file có những cột gì; định nghĩa đó nằm trong **Glue Data Catalog**. Có thể tự viết `CREATE TABLE`, hoặc để **Glue crawler** đọc dữ liệu và tự tạo bảng:

```hcl
resource "aws_glue_crawler" "events" {
  count         = var.streaming ? 1 : 0
  name          = "todo-events"
  role          = aws_iam_role.glue[0].arn
  database_name = aws_glue_catalog_database.todo[0].name

  s3_target {
    path = "s3://${aws_s3_bucket.analytics[0].bucket}/events/"
  }
}

resource "aws_athena_workgroup" "todo" {
  count         = var.streaming ? 1 : 0
  name          = "todo"
  force_destroy = true

  configuration {
    enforce_workgroup_configuration = true
    bytes_scanned_cutoff_per_query  = 104857600
    result_configuration {
      output_location = "s3://${aws_s3_bucket.analytics[0].bucket}/athena-results/"
    }
  }
}
```

```text
$ aws glue start-crawler --name todo-events
$ aws glue get-crawler --name todo-events --query "Crawler.{State:State, LastCrawl:LastCrawl.Status}"
{
    "State": "READY",
    "LastCrawl": "SUCCEEDED"
}
$ aws glue get-crawler-metrics --crawler-name-list todo-events --query "CrawlerMetricsList[0].{TablesCreated:TablesCreated, LastRuntimeSeconds:LastRuntimeSeconds}"
{
    "TablesCreated": 1,
    "LastRuntimeSeconds": 37.095
}
$ aws glue get-table --database-name todo_analytics --name events --query "Table.{Columns: StorageDescriptor.Columns[].[Name, Type], Partitions: PartitionKeys[].[Name, Type], Classification: Parameters.classification}"
{
    "Columns": [
        [
            "event",
            "string"
        ],
        [
            "owner",
            "string"
        ],
        [
            "title",
            "string"
        ],
        [
            "seq",
            "int"
        ]
    ],
    "Partitions": [
        [
            "dt",
            "string"
        ]
    ],
    "Classification": "json"
}
```

Crawler chạy khoảng 37 giây, nhận ra file là JSON, tạo bảng `events` với bốn cột đúng kiểu, và nhận `dt` là cột partition nhờ tên thư mục. Truy vấn:

```text
$ aws athena start-query-execution --work-group todo --query-execution-context Database=todo_analytics --query-string "SELECT event, count(*) AS n FROM events GROUP BY event ORDER BY n DESC"
-- SUCCEEDED, quét 1662 byte, 481 ms
["event","n","created","177","done","99","deleted","24"]
$ aws athena start-query-execution --work-group todo --query-execution-context Database=todo_analytics --query-string "SELECT owner, count_if(event = 'done') AS done, count(*) AS total FROM events WHERE dt = '2026-12-14' GROUP BY owner ORDER BY owner"
-- SUCCEEDED, quét 1662 byte, 447 ms
["owner","done","total","an","37","103","lan","27","104","minh","35","93"]
$ aws athena start-query-execution --work-group todo --query-execution-context Database=todo_analytics --query-string "SELECT title, count(*) AS n FROM events WHERE event = 'created' GROUP BY title ORDER BY n DESC LIMIT 3"
-- SUCCEEDED, quét 1662 byte, 483 ms
["title","n","Tập thể dục","37","Đọc sách","36","Mua sữa","29"]
$ aws athena start-query-execution --work-group todo --query-execution-context Database=todo_analytics --query-string "SELECT count(*) AS n FROM events WHERE dt = '2026-12-13'"
-- SUCCEEDED, quét 0 byte, 315 ms
["n","0"]
```

- Ba câu đầu quét đúng 1.662 byte: kích thước file nén. Athena tính tiền theo dữ liệu quét sau nén, tối thiểu 10 MB mỗi câu.
- Câu cuối lọc `dt = '2026-12-13'`, một partition không tồn tại: Athena không đọc file nào, **quét 0 byte**. Đây là **partition pruning**: chia dữ liệu theo cột hay lọc (ngày, khách hàng) giảm mạnh lượng dữ liệu quét và chi phí.
- Workgroup `todo` chặn mọi câu quét quá 100 MB: một `SELECT *` trên bảng lớn bị huỷ thay vì tạo hoá đơn bất ngờ.

Ba cách giảm chi phí Athena hay gặp trong đề: chia partition, dùng định dạng cột như **Parquet** hay ORC (chỉ đọc cột cần, nén tốt hơn), và gộp nhiều file nhỏ thành file lớn hơn. Firehose có thể chuyển JSON sang Parquet ngay khi ghi.

#### 5. Các dịch vụ dữ liệu khác cho đề thi

Lab không dựng các dịch vụ dưới đây (phần lớn tính tiền theo giờ và cần nhiều thời gian), nhưng đề SAA thường hỏi chọn dịch vụ nào cho một yêu cầu:

| Dịch vụ | Là gì | Chọn khi |
|---|---|---|
| **Amazon Redshift** | Data warehouse dạng cột, SQL, có bản provisioned và Serverless | Phân tích, báo cáo trên dữ liệu có cấu trúc lớn (TB tới PB), BI cần truy vấn phức tạp nhanh; **Redshift Spectrum** truy vấn thêm dữ liệu trên S3 |
| **Amazon EMR** | Cụm Hadoop, Spark, Hive, Presto do AWS quản lý (trên EC2, EKS hoặc Serverless) | Xử lý big data bằng Spark, Hadoop có sẵn; cần kiểm soát framework; chuyển cụm Hadoop on-premises lên AWS |
| **Amazon OpenSearch Service** | Elasticsearch/OpenSearch do AWS quản lý | Tìm kiếm toàn văn, phân tích log và dashboard (OpenSearch Dashboards) |
| **AWS Glue** (ETL) | Job Spark serverless, Data Catalog, crawler, DataBrew | Biến đổi dữ liệu (ETL) không quản lý cụm; Data Catalog dùng chung |
| **Athena** | SQL serverless trên S3 | Truy vấn thỉnh thoảng, ad-hoc trên dữ liệu ở S3, trả theo dữ liệu quét |
| **Amazon QuickSight** | Dịch vụ BI, dashboard | Dashboard cho người dùng nghiệp vụ, đọc từ Athena, Redshift, RDS... |
| **AWS Lake Formation** | Xây và phân quyền data lake trên S3 | Phân quyền theo cột, theo dòng cho nhiều nhóm trên một data lake |
| **Amazon MSK** | Apache Kafka do AWS quản lý | Đã dùng Kafka, cần tương thích API Kafka |
| **Managed Service for Apache Flink** | Xử lý luồng thời gian thực bằng Flink hoặc SQL | Tính toán trên Kinesis, MSK theo cửa sổ thời gian (đếm, phát hiện bất thường) |

Một kiến trúc mẫu kết hợp chúng: ứng dụng ghi sự kiện vào Kinesis Data Streams; Flink tính chỉ số thời gian thực; Firehose ghi bản gốc vào S3 dạng Parquet; Glue Data Catalog mô tả dữ liệu; Athena cho truy vấn ad-hoc; Redshift cho báo cáo định kỳ; QuickSight hiển thị dashboard.

#### 6. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** Chạy trước khi dọn tài nguyên:

```text
$ bash lab/data-46/check-46.sh
PASS  1. todo-process: urgent-2 thành công, missing-2 dừng ở TodoNotFound
PASS  2. Kinesis stream todo-events ACTIVE, 1 shard
PASS  3. Firehose đọc từ Kinesis stream
PASS  4. Firehose đã ghi 1 file vào S3
PASS  5. Glue Data Catalog có bảng events, partition dt
PASS  6. Athena đếm được 300 sự kiện
Kết quả: 6 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Thêm một state `Parallel` vào `todo-process` để vừa gửi message vào `todo-email` vừa ghi một sự kiện vào Kinesis stream. Cấu hình Firehose chuyển dữ liệu sang Parquet (cần một bảng Glue mô tả schema) và so lượng dữ liệu Athena quét.

**Mức 3, trả lời không cần console.** Vì sao `Catch` với `States.ALL` không cứu được execution `missing-1`? Một stream nhận 3 MB/s dữ liệu cần ít nhất mấy shard ở chế độ provisioned? Vì sao lọc theo cột partition làm câu Athena rẻ hơn?

#### 7. Dọn tài nguyên

Kinesis stream tính tiền theo giờ, nên tôi xoá toàn bộ stack `infra/data` ngay sau khi chạy xong kiểm tra:

```text
$ terraform -chdir=infra/data destroy
aws_kinesis_firehose_delivery_stream.to_s3[0]: Destruction complete after 14s
aws_iam_role_policy.firehose[0]: Destruction complete after 0s
aws_iam_role.firehose[0]: Destruction complete after 1s
aws_s3_bucket.analytics[0]: Destruction complete after 1s
aws_kinesis_stream.events[0]: Destruction complete after 10s
aws_sfn_state_machine.process: Destruction complete after 34s
Apply complete! Resources: 0 added, 0 changed, 16 destroyed.
```

Bucket có `force_destroy = true` nên bị xoá cùng các file của Firehose và kết quả của Athena. Đây là bài cuối của nhóm serverless, nên các stack còn lại của Bài 41 tới 44 (`infra/apigw`, `infra/mail`, `infra/lambda`, `infra/auth`, bảng `todos`) cũng được xoá, theo thứ tự ngược với lúc tạo.

#### Tóm tắt

- Step Functions mô tả quy trình nhiều bước bằng state machine: Task, Choice, Wait, Parallel, Map, Succeed, Fail. Service integration gọi thẳng API của dịch vụ AWS, không cần Lambda. Retry và Catch xử lý lỗi của task, nhưng `States.ALL` không bắt `States.Runtime` (lỗi đường dẫn dữ liệu) và `States.DataLimitExceeded`.
- Standard workflow: tới 1 năm, chạy đúng một lần, lịch sử 90 ngày, tính theo state transition. Express: tới 5 phút, khối lượng lớn, tính theo số lần chạy và thời gian.
- Kinesis Data Streams giữ luồng bản ghi 24 giờ tới 365 ngày, nhiều consumer đọc độc lập và đọc lại được; thứ tự theo partition key trong shard; mỗi shard ghi 1 MB/s hoặc 1.000 bản ghi/s, đọc 2 MB/s; enhanced fan-out cho nhiều consumer.
- Firehose gom dữ liệu rồi ghi vào S3, Redshift, OpenSearch...; gần thời gian thực theo buffering; có thể biến đổi bằng Lambda và chuyển sang Parquet.
- Glue crawler tạo bảng trong Data Catalog; Athena chạy SQL trên S3, tính theo dữ liệu quét; partition, Parquet và workgroup giới hạn giúp giảm chi phí.
- Redshift cho data warehouse, EMR cho Spark/Hadoop, OpenSearch cho tìm kiếm và log, QuickSight cho dashboard, Lake Formation cho phân quyền data lake, MSK cho Kafka.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Điều phối nhiều Lambda, có rẽ nhánh, retry, chờ người duyệt | Step Functions (Standard, `.waitForTaskToken`) |
| Quy trình xử lý sự kiện ngắn, hàng chục nghìn lần mỗi giây | Step Functions Express |
| Thu thập click, log thời gian thực, nhiều ứng dụng cùng xử lý, đọc lại được | Kinesis Data Streams |
| Đưa dữ liệu streaming vào S3, Redshift, OpenSearch mà không viết consumer | Amazon Data Firehose |
| Truy vấn SQL ad-hoc trên dữ liệu ở S3, không quản lý server | Athena (+ Glue Data Catalog) |
| Giảm chi phí Athena | Partition, Parquet/ORC, nén, gộp file nhỏ |
| Data warehouse cho báo cáo, BI trên dữ liệu lớn | Redshift (Spectrum để đọc thêm dữ liệu S3) |
| Chạy Spark, Hadoop có sẵn | EMR |
| Tìm kiếm toàn văn, phân tích log có dashboard | OpenSearch Service |
| ETL serverless, tự phát hiện schema | AWS Glue (job, crawler) |
| Dashboard cho người dùng nghiệp vụ | QuickSight |
| Đang dùng Kafka, muốn dịch vụ quản lý | Amazon MSK |
| Phân tích luồng theo cửa sổ thời gian thực | Managed Service for Apache Flink |

#### Câu hỏi ôn tập

**1.** Quy trình duyệt đơn nghỉ phép: gửi email cho quản lý, chờ quản lý duyệt (có thể vài ngày), rồi cập nhật hệ thống nhân sự. Dùng gì để không phải chạy một tiến trình chờ suốt mấy ngày?

<details markdown="1"><summary>Đáp án</summary>
Step Functions Standard workflow với mẫu Wait for Callback: Task gửi email kèm task token (`.waitForTaskToken`), execution tạm dừng không tốn tài nguyên. Khi quản lý bấm duyệt, một API gọi `SendTaskSuccess` (hoặc `SendTaskFailure`) với token đó, execution đi tiếp. Standard workflow chạy được tới 1 năm; Express chỉ 5 phút.
</details>

**2.** State machine có Catch `States.ALL` trên một Task, nhưng execution vẫn thất bại với lỗi `States.Runtime` mà không đi vào nhánh xử lý lỗi. Vì sao, và nên sửa thế nào?

<details markdown="1"><summary>Đáp án</summary>
`States.Runtime` là lỗi xử lý dữ liệu của chính state machine (ví dụ JSONPath trong `ResultSelector`, `InputPath` trỏ tới trường không tồn tại), không phải lỗi của task, và `States.ALL` không bắt được nó. Sửa bằng cách không truy cập trường có thể vắng mặt: giữ cả kết quả vào một `ResultPath`, dùng Choice state với `IsPresent` để kiểm tra trước, rồi mới lấy giá trị.
</details>

**3.** Một ứng dụng thu thập 5.000 sự kiện mỗi giây từ thiết bị IoT. Ba nhóm cần xử lý cùng luồng dữ liệu: cảnh báo thời gian thực, lưu trữ lâu dài trên S3, và một mô hình học máy cần đọc lại dữ liệu của 3 ngày gần nhất. Kiến trúc nào phù hợp?

<details markdown="1"><summary>Đáp án</summary>
Kinesis Data Streams với retention ít nhất 3 ngày (72 giờ) và đủ shard (mỗi shard 1.000 bản ghi/s khi ghi, hoặc dùng on-demand). Nhóm cảnh báo đọc bằng Lambda hoặc Flink, nhóm lưu trữ dùng Firehose ghi vào S3, nhóm học máy đọc lại từ vị trí theo thời gian. Mỗi consumer đọc độc lập; dùng enhanced fan-out nếu nhiều consumer cùng đọc. SQS không phù hợp vì mỗi message chỉ cho một consumer và không đọc lại được.
</details>

**4.** Công ty lưu log truy cập trên S3 dạng JSON, mỗi ngày vài trăm GB. Nhóm phân tích chạy vài câu SQL mỗi tuần, chủ yếu lọc theo ngày. Cách rẻ nhất để truy vấn, và làm sao giảm chi phí mỗi câu?

<details markdown="1"><summary>Đáp án</summary>
Athena với bảng trong Glue Data Catalog: không có server, chỉ trả tiền theo dữ liệu quét, phù hợp truy vấn thỉnh thoảng (Redshift tính theo giờ hoặc theo RPU, tốn hơn cho vài câu mỗi tuần). Giảm chi phí: chia partition theo ngày (đường dẫn `dt=YYYY-MM-DD/`) và luôn lọc theo partition, chuyển dữ liệu sang Parquet (đọc ít cột, nén tốt), nén file, đặt giới hạn dữ liệu quét trong workgroup.
</details>

**5.** Một đội đang chạy cụm Hadoop và Spark on-premises để xử lý dữ liệu hằng đêm và muốn chuyển lên AWS với ít thay đổi code nhất. Một đội khác cần tìm kiếm toàn văn trên mô tả sản phẩm. Chọn dịch vụ nào cho mỗi đội?

<details markdown="1"><summary>Đáp án</summary>
Đội Hadoop/Spark dùng Amazon EMR: chạy đúng các framework đó, có thể dùng instance Spot cho task node và tắt cụm sau khi xử lý xong (hoặc EMR Serverless). Đội tìm kiếm dùng Amazon OpenSearch Service, có thể đồng bộ dữ liệu từ DynamoDB hay RDS qua zero-ETL integration hoặc pipeline.
</details>

Bài 47 mở nhóm bài về quan sát hệ thống: CloudWatch metric, alarm, log và dashboard, X-Ray, và cách theo dõi toàn bộ todo app đã dựng từ đầu series.
