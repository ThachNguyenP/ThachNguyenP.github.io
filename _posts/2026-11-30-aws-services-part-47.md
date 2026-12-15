---
layout: post
title:  "376. AWS cho backend developer (Bài 47: CloudWatch và X-Ray: metric, custom metric, log, Logs Insights, alarm, dashboard và trace)."
date:   2026-11-30 15:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudWatch, X-Ray, OpenTelemetry, Lambda, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 47
---
Từ Bài 41 tới Bài 46, todo app đã chạy trên Lambda, API Gateway, DynamoDB, SQS và nhiều dịch vụ khác. Khi một người dùng báo "API chậm" hay "tạo todo bị lỗi", ta cần trả lời được ba câu hỏi: hệ thống có đang lỗi không và lỗi từ lúc nào (**metric**), chuyện gì đã xảy ra trong một request cụ thể (**log**), và thời gian của request đó tiêu vào đâu (**trace**). Ta cũng không muốn ngồi nhìn màn hình cả ngày, nên cần **alarm** tự báo khi có vấn đề.

Bài này dùng **Amazon CloudWatch** cho metric, log, alarm và dashboard, và **AWS X-Ray** (nay nằm trong mục Traces của CloudWatch) cho trace. Lab dựng lại todo API của Bài 43, tạo traffic thật gồm một giai đoạn bình thường và một giai đoạn có sự cố (request chậm và Lambda timeout), rồi xem các công cụ này phát hiện sự cố ra sao.

> **Trong bài này**
> - **Bạn sẽ làm được:** đọc metric có sẵn của Lambda và API Gateway; tạo custom metric theo 3 cách (`PutMetricData`, Embedded Metric Format, metric filter); truy vấn log bằng Logs Insights; tạo alarm, composite alarm gửi thông báo qua SNS; dựng dashboard bằng Terraform; bật X-Ray tracing cho Lambda bằng OpenTelemetry và đọc một trace.
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** dưới 0,1 USD: 2 alarm (0,10 USD mỗi alarm-tháng) và 1 composite alarm (0,50 USD mỗi tháng) tính theo giờ dùng, 4 custom metric (0,30 USD mỗi metric-tháng, tính theo giờ), log ingest 0,70 USD mỗi GB, Logs Insights 0,007 USD mỗi GB quét, X-Ray có 100.000 trace miễn phí mỗi tháng, 3 dashboard đầu tiên miễn phí.
> - **Cần có:** bảng `todos` (Bài 32), Cognito (Bài 36), Lambda `todo-api` (Bài 41–42), HTTP API (Bài 43).
> - **Đề thi SAA-C03:** đề hay hỏi: metric nào có sẵn và metric nào cần CloudWatch agent (memory, disk của EC2), alarm và hành động của nó (SNS, Auto Scaling, EC2 action), log retention và xuất log, metric filter, phân biệt CloudWatch, CloudTrail, X-Ray, Config.

> **Thuật ngữ trong bài**
> - **Metric**: một chuỗi số theo thời gian, ví dụ số request mỗi phút. Mỗi metric thuộc một **namespace** (`AWS/Lambda`, `TodoApp`) và được phân biệt bằng **dimension** (`FunctionName=todo-api`).
> - **Statistic**: cách gộp các điểm dữ liệu trong một **period**: `Sum`, `Average`, `Maximum`, `SampleCount` hay percentile như `p95` (95% request nhanh hơn giá trị này).
> - **Log group, log stream**: log group chứa log của một ứng dụng (ví dụ `/aws/lambda/todo-api`), mỗi log stream là log của một nguồn (một môi trường thực thi của Lambda, một container).
> - **Alarm**: theo dõi một metric, chuyển trạng thái `OK`, `ALARM`, `INSUFFICIENT_DATA` và chạy hành động khi đổi trạng thái.
> - **Trace, segment, span**: trace là toàn bộ hành trình của một request qua các dịch vụ; mỗi dịch vụ ghi một segment (OpenTelemetry gọi là span), bên trong có subsegment cho từng lời gọi ra ngoài.

#### 1. Metric, log, trace: mỗi thứ trả lời một câu hỏi

| | Câu hỏi | Dịch vụ | Trong lab |
|---|---|---|---|
| Metric | Hệ thống có ổn không, từ lúc nào thì không ổn? | CloudWatch Metrics | Số request, 4xx, 5xx, latency của API; Errors, Duration của Lambda; metric tự tạo trong namespace `TodoApp` |
| Log | Chuyện gì đã xảy ra trong một request? | CloudWatch Logs, Logs Insights | Log JSON của Lambda, access log của HTTP API |
| Trace | Thời gian của request tiêu vào đâu, qua những dịch vụ nào? | AWS X-Ray (Traces trong console CloudWatch) | Lambda, lời gọi DynamoDB |
| Alarm | Ai báo cho tôi khi có vấn đề? | CloudWatch Alarms + SNS | Alarm lỗi Lambda, alarm p95 latency, composite alarm |
| Dashboard | Nhìn tổng thể ở một chỗ | CloudWatch Dashboards | Dashboard `todo-api` với 6 widget |

Đề thi hay đặt CloudWatch cạnh ba dịch vụ có tên gần giống về mục đích: **CloudTrail** ghi lại ai đã gọi API nào của AWS (Bài 37), **AWS Config** ghi lại cấu hình tài nguyên thay đổi ra sao, và **X-Ray** theo dõi request của ứng dụng. CloudWatch thì đo hiệu năng và sức khoẻ.

#### 2. Chuẩn bị: dựng lại app và bật tracing

Các stack `infra/dynamodb`, `infra/auth`, `infra/lambda`, `infra/apigw` của Bài 41–43 được dựng lại (không có custom domain, không gửi email). Function `todo-api` thêm hai thứ cho bài này: **X-Ray active tracing** và layer **ADOT** (AWS Distro for OpenTelemetry).

```hcl
# infra/lambda/main.tf (trích)
  # Bài 47: thêm layer ADOT (OpenTelemetry của AWS) để trace cả lời gọi DynamoDB
  layers = concat([aws_lambda_layer_version.todo_core.arn], var.otel_layer_arn == "" ? [] : [var.otel_layer_arn])

  environment {
    variables = {
      # ...
      # Bài 47: script của layer ADOT bọc runtime, tự instrument boto3 và urllib
      AWS_LAMBDA_EXEC_WRAPPER = var.otel_layer_arn == "" ? "" : "/opt/otel-instrument"
    }
  }

  # Bài 47: X-Ray active tracing
  tracing_config {
    mode = var.tracing ? "Active" : "PassThrough"
  }
```

```hcl
# infra/lambda/terraform.tfvars
# Bài 47: API không gửi email (stack mail đã xoá)
in_vpc           = false
email_queue_name = ""
live_version     = ""
runtime          = "python3.14"
tracing          = true
otel_layer_arn   = "arn:aws:lambda:ap-southeast-1:615299751070:layer:AWSOpenTelemetryDistroPython:31"
```

- `tracing_config { mode = "Active" }`: Lambda tự ghi segment cho phần việc của nó (nhận request, khởi tạo, chạy handler) và gửi lên X-Ray. Chỉ bật cái này thì trace dừng ở ranh giới function: ta biết function chạy 180 ms nhưng không biết bao nhiêu trong đó là chờ DynamoDB.
- Layer `AWSOpenTelemetryDistroPython` cùng biến `AWS_LAMBDA_EXEC_WRAPPER=/opt/otel-instrument`: script của layer khởi động OpenTelemetry trước code của ta và tự instrument các thư viện phổ biến (boto3, urllib, requests...). Mỗi lời gọi DynamoDB thành một span riêng, không cần sửa code.
- Role của function được gắn managed policy `CloudWatchLambdaApplicationSignalsExecutionRolePolicy` để gửi trace.
- Lúc viết bài, layer ADOT mới nhất (version 31) chỉ ghi `python3.10` tới `python3.14` trong danh sách runtime tương thích, nên function chạy `python3.14` thay vì `python3.15` như Bài 41. Khi dùng một layer của bên khác, luôn kiểm tra runtime và kiến trúc (`aws lambda get-layer-version-by-arn`) trước khi đổi runtime.

AWS từng cung cấp **X-Ray SDK** riêng cho từng ngôn ngữ (gắn `patch_all()` vào code); từ năm 2026 SDK này ở chế độ bảo trì và AWS khuyên dùng OpenTelemetry, chuẩn mở mà nhiều hệ thống quan sát khác (Datadog, Grafana, New Relic) cũng nhận.

Cái giá của layer là cold start dài hơn. Ở Bài 41, init của function (không có layer) khoảng 400–490 ms; với layer ADOT, hai lần cold start trong lab này mất trung bình 1.138 ms (kết quả Logs Insights ở mục 5).

Để có dữ liệu, script `lab/observe-47/traffic.sh` gửi request liên tục khoảng 2–3 request mỗi giây (dưới giới hạn 5 request/s của stage) trong ba giai đoạn:

| Giai đoạn | Giờ (+07) | Traffic |
|---|---|---|
| Bình thường | 23:12–23:16 | `GET /api/todos` của Lan và Minh, `GET /api/info`, `POST /api/todos`, cùng một số request lỗi phía client: sai đường dẫn (`/api/todo`), thiếu token, tiêu đề rỗng |
| Sự cố | 23:16–23:21 | Thêm `GET /api/burn?rounds=300000` (khoảng 1,3 giây mỗi request) và cứ khoảng 40 giây một request `rounds=3000000` chạy quá timeout 10 giây của Lambda |
| Hồi phục | 23:21–23:26 | Như giai đoạn bình thường |

#### 3. Metric có sẵn

##### 3.1. Namespace, dimension, statistic

Mọi dịch vụ AWS tự gửi metric vào CloudWatch, không cần cài gì. Lambda gửi vào namespace `AWS/Lambda` (dimension `FunctionName`, `Resource`), HTTP API gửi vào `AWS/ApiGateway` (dimension `ApiId`, `Stage`). Một metric được xác định bằng namespace + tên + bộ dimension; đổi một dimension là một metric khác.

| Metric | Namespace | Ý nghĩa | Statistic nên dùng |
|---|---|---|---|
| `Count` | AWS/ApiGateway | Số request API Gateway nhận | `Sum` |
| `4xx`, `5xx` | AWS/ApiGateway | Số response lỗi phía client, phía server | `Sum` |
| `Latency` | AWS/ApiGateway | Thời gian từ khi API Gateway nhận request tới khi trả response | `p95`, `p99` |
| `Invocations`, `Errors`, `Throttles` | AWS/Lambda | Số lần chạy, số lần lỗi (exception, timeout), số lần bị từ chối vì hết concurrency | `Sum` |
| `Duration` | AWS/Lambda | Thời gian chạy handler | `p95`, `Maximum` |
| `ConcurrentExecutions` | AWS/Lambda | Số môi trường thực thi đang chạy cùng lúc | `Maximum` |

Với latency, `Average` dễ che mất vấn đề: 95 request 40 ms và 5 request 10 giây cho trung bình khoảng 540 ms, trông "chấp nhận được", trong khi 5% người dùng chờ 10 giây. **Percentile** `p95` trả lời câu "95% request nhanh hơn bao nhiêu", phản ánh trải nghiệm của nhóm người dùng chịu thiệt nhất.

Metric của Lambda và API Gateway có độ phân giải 1 phút. EC2 mặc định gửi 5 phút một lần (**basic monitoring**); bật **detailed monitoring** (tính phí) thì 1 phút. Custom metric có thể là **high-resolution**, tới 1 giây.

##### 3.2. Đọc metric của giai đoạn sự cố

Script `metrics.py` gọi `get-metric-data` một lần cho 6 metric và in theo từng phút:

```text
$ python3 metrics.py $API_ID 2026-12-14T16:12:00Z 2026-12-14T16:27:00Z 60
giờ (+07)         requests        api_4xx        api_5xx    latency_p95  lambda_errors   duration_p95
23:12                   74              7              0             94              0             47
23:13                  130             13              0             51              0             44
23:14                  124             11              0             84              0             44
23:15                  127             13              0             56              0             44
23:16                   86              7              0           1423              0           1451
23:17                   62              3              2           1830              2           1827
23:18                   68              4              1           1650              1           1652
23:19                   65              5              1           1806              1           1810
23:20                   65              4              2           1808              2           1812
23:21                   58              4              1           1701              1           1709
23:22                  124             12              0             45              0             59
23:23                  126             13              0             58              0             59
23:24                  126             12              0             56              0             63
23:25                  127             12              0             55              0             62
23:26                   93             10              0             68              0             62
```

- Giai đoạn bình thường, p95 latency của API khoảng 50–90 ms, không có lỗi 5xx.
- Từ 23:16, p95 vọt lên 1.400–1.800 ms vì các request `/api/burn`. Số request mỗi phút giảm còn khoảng 60, vì script chờ các request chậm.
- Mỗi lần Lambda timeout, `Errors` của Lambda tăng 1 và `5xx` của API tăng 1: HTTP API trả `503 Service Unavailable` cho client khi integration Lambda lỗi.
- Cột `api_4xx` khoảng 10–13 mỗi phút, nhưng như mục 5 sẽ cho thấy, không phải lỗi 4xx nào cũng tới được Lambda.

#### 4. Custom metric: ba cách

Metric có sẵn không biết gì về nghiệp vụ: bao nhiêu todo được tạo, bao nhiêu lần deploy. Có ba cách đưa số liệu của ứng dụng vào CloudWatch:

| Cách | Hoạt động | Khi nào dùng |
|---|---|---|
| `PutMetricData` | Gọi API trực tiếp từ code, script, CLI | Script, job định kỳ, số liệu không nằm trong log |
| Embedded Metric Format (EMF) | Ghi một dòng log JSON có cấu trúc đặc biệt; CloudWatch Logs tự tách thành metric | Lambda, container: không thêm lời gọi mạng, không làm chậm request |
| Metric filter | Một bộ lọc trên log group; mỗi dòng log khớp pattern cộng vào một metric | Đếm những thứ đã có trong log mà không sửa code |

**Cách 1, `PutMetricData`**, ví dụ ghi một lần deploy:

```text
$ aws cloudwatch put-metric-data --namespace TodoApp --metric-name Deployments --dimensions Service=todo-api --value 1 --unit Count
(không có output: thành công)
```

**Cách 2, EMF.** Handler thêm hàm `emit_metric` và gọi nó sau khi tạo todo:

```python
def emit_metric(name, value, unit="Count", **dims):
    """Bài 47: custom metric theo Embedded Metric Format (EMF).

    In ra một dòng JSON có khoá _aws; CloudWatch Logs tự tách thành metric
    trong namespace TodoApp, không cần gọi PutMetricData.
    """
    print(json.dumps({
        "_aws": {
            "Timestamp": int(time.time() * 1000),
            "CloudWatchMetrics": [{
                "Namespace": "TodoApp",
                "Dimensions": [list(dims)],
                "Metrics": [{"Name": name, "Unit": unit}],
            }],
        },
        name: value,
        **dims,
    }))

# trong route POST /api/todos
            emit_metric("TodosCreated", 1, Service="todo-api")
            return respond(201, todo)
```

Dòng log mà Lambda ghi ra:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-api --filter-pattern "TodosCreated" --max-items 1 --query "events[0].message" --output text | jq .
{
  "_aws": {
    "Timestamp": 1797264585966,
    "CloudWatchMetrics": [
      {
        "Namespace": "TodoApp",
        "Dimensions": [
          [
            "Service"
          ]
        ],
        "Metrics": [
          {
            "Name": "TodosCreated",
            "Unit": "Count"
          }
        ]
      }
    ]
  },
  "TodosCreated": 1,
  "Service": "todo-api"
}
```

Khoá `_aws.CloudWatchMetrics` khai báo namespace, dimension và tên metric; giá trị nằm ở trường cùng tên (`"TodosCreated": 1`). Function đang dùng log format JSON (Bài 42) nhưng dòng `print` này vẫn được giữ nguyên vì nó đã là JSON. Thư viện **Powertools for AWS Lambda** có sẵn lớp `Metrics` tạo dòng EMF như vậy.

**Cách 3, metric filter**, khai báo trong stack mới `infra/observe`:

```hcl
resource "aws_cloudwatch_log_metric_filter" "timeouts" {
  name           = "todo-api-timeouts"
  log_group_name = local.log_group
  pattern        = "{ $.type = \"platform.report\" && $.record.status = \"timeout\" }"

  metric_transformation {
    name          = "LambdaTimeouts"
    namespace     = "TodoApp"
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}
```

Khi Lambda bị timeout, code của ta bị dừng giữa chừng, không kịp ghi log. Nhưng Lambda vẫn ghi dòng `platform.report` với `"status": "timeout"`, nên metric filter đếm được. Filter thứ hai, `ClientErrors`, đếm các dòng log `request` có `status` từ 400 tới 499.

```text
$ aws cloudwatch list-metrics --namespace TodoApp --query "Metrics[].[MetricName, Dimensions[0].Name, Dimensions[0].Value]" --output text
ClientErrors	None	None
Deployments	Service	todo-api
LambdaTimeouts	None	None
TodosCreated	Service	todo-api
$ aws cloudwatch get-metric-statistics --namespace TodoApp --metric-name TodosCreated --dimensions Name=Service,Value=todo-api --statistics Sum --period 3600 \
    --start-time 2026-12-14T16:00:00Z --end-time 2026-12-14T17:00:00Z --query 'Datapoints[0].Sum'
122.0
$ aws cloudwatch get-metric-statistics --namespace TodoApp --metric-name Deployments --dimensions Name=Service,Value=todo-api --statistics Sum --period 3600 \
    --start-time 2026-12-14T16:00:00Z --end-time 2026-12-14T17:00:00Z --query 'Datapoints[0].Sum'
1.0
$ aws cloudwatch get-metric-statistics --namespace TodoApp --metric-name LambdaTimeouts  --statistics Sum --period 3600 \
    --start-time 2026-12-14T16:00:00Z --end-time 2026-12-14T17:00:00Z --query 'Datapoints[0].Sum'
7.0
$ aws cloudwatch get-metric-statistics --namespace TodoApp --metric-name ClientErrors  --statistics Sum --period 3600 \
    --start-time 2026-12-14T16:00:00Z --end-time 2026-12-14T17:00:00Z --query 'Datapoints[0].Sum'
60.0
```

Cả 4 metric đều có số liệu. Có một điểm lệch tôi chưa giải thích được: log có đúng 120 dòng EMF và 59 dòng `request` status 400 (đếm bằng Logs Insights và `filter-log-events`), trong khi metric ghi 122 và 60. Metric tách từ log phù hợp để theo dõi xu hướng và báo động; số liệu cần chính xác tuyệt đối (tính tiền, đối soát) nên lấy từ database.

Mỗi tổ hợp namespace + tên + giá trị dimension là một metric tính phí riêng (0,30 USD mỗi metric-tháng). Đừng đặt dimension có rất nhiều giá trị như user id hay request id: một nghìn người dùng thành một nghìn metric. Những trường như vậy để trong log và truy vấn bằng Logs Insights.

#### 5. Log và Logs Insights

##### 5.1. Log group và retention

Log group `/aws/lambda/todo-api` do Terraform tạo ở Bài 41 với `retention_in_days = 7`. Mặc định log group giữ log mãi mãi, và phí lưu trữ (0,03 USD mỗi GB-tháng) tăng dần theo thời gian, nên luôn đặt retention. Log cần giữ lâu để kiểm toán thì xuất sang S3 (`create-export-task`, hoặc subscription filter tới Firehose) rồi dùng S3 lifecycle (Bài 25).

CloudWatch Logs có hai log class: **Standard** đầy đủ tính năng, và **Infrequent Access** có phí ingest thấp hơn nhưng thiếu một số tính năng, như metric filter hay tách metric từ EMF; hợp với log chỉ lưu để thỉnh thoảng tra cứu. Log class chỉ chọn được khi tạo log group.

##### 5.2. Logs Insights

**Logs Insights** truy vấn log bằng một ngôn ngữ riêng (`fields`, `filter`, `stats`, `sort`, `limit`), tính tiền theo dữ liệu quét (0,007 USD mỗi GB). Script `insights.sh` gọi `start-query` rồi chờ kết quả. Bốn câu hỏi về 20 phút vừa qua (cột thời gian của Logs Insights theo UTC):

```text
$ bash insights.sh 20 'filter message = "request" | stats count(*) as n by path, status | sort n desc'
          path          status               n
    /api/todos             200             422
     /api/info             200             212
     /api/burn             200             114
    /api/todos             201              70
    /api/todos             400              34
-- Complete: quét 2664 dòng log, 1027888 byte, khớp 852

$ bash insights.sh 20 'filter type = "platform.report" | stats count(*) as invocations, sum(record.status = "timeout") as timeouts, pct(record.metrics.durationMs, 50) as p50_ms, pct(record.metrics.durationMs, 95) as p95_ms by bin(2m) as minute | sort minute'
        minute     invocations        timeouts          p50_ms          p95_ms
2026-12-14 16:08:00.000               2               0          11.097         181.693
2026-12-14 16:12:00.000             194               0         28.6262         42.9965
2026-12-14 16:14:00.000             238               0         30.4867         43.1257
2026-12-14 16:16:00.000             140               1         33.6241       1656.2221
2026-12-14 16:18:00.000             129               3         44.3053       1748.0698
2026-12-14 16:20:00.000             120               3         42.3991       1749.8179
2026-12-14 16:22:00.000              36               0          28.996          63.469
-- Complete: quét 2664 dòng log, 1027888 byte, khớp 859

$ bash insights.sh 20 'filter type = "platform.report" and record.status != "success" | fields @timestamp, record.status as status, record.metrics.durationMs as duration_ms, record.requestId as request_id | sort @timestamp desc | limit 5'
    @timestamp          status     duration_ms      request_id
2026-12-14 16:21:40.014         timeout         10000.0  390d0f7b-bf9e-4825-bba5-fe39aec8cc4f
2026-12-14 16:20:56.933         timeout         10000.0  193d2739-2241-4c15-8213-49cf6fafc970
2026-12-14 16:20:13.194         timeout         10000.0  70d44d3f-c32d-406b-ade0-05a5daf6d3b3
2026-12-14 16:19:28.251         timeout         10000.0  90c12efb-a03e-4ebb-918a-361ac148bfdd
2026-12-14 16:18:44.138         timeout         10000.0  0570b582-23ee-4b83-8b42-7bda0203e873
-- Complete: quét 2306 dòng log, 896367 byte, khớp 7

$ bash insights.sh 20 'filter type = "platform.report" and ispresent(record.metrics.initDurationMs) | stats count(*) as cold_starts, avg(record.metrics.initDurationMs) as avg_init_ms, max(record.metrics.initDurationMs) as max_init_ms'
   cold_starts     avg_init_ms     max_init_ms
             2        1137.583        1269.391
-- Complete: quét 2253 dòng log, 867473 byte, khớp 2

```

- Câu 1 cho thấy Lambda chỉ trả về 200, 201 và 400.
- Câu 2 tính p50 và p95 của `durationMs` theo từng khoảng 2 phút, từ dòng `platform.report`. Giai đoạn sự cố hiện rõ ở các khoảng 16:16 tới 16:20 UTC, cùng 7 lần timeout.
- Câu 3 lấy 5 request lỗi gần nhất kèm `request_id`. Với `request_id`, ta lọc được mọi dòng log của đúng request đó.
- Câu 4 đo cold start: 2 lần, trung bình 1.138 ms.

##### 5.3. Lỗi 4xx không tới Lambda

Metric `4xx` của API báo khoảng 130 lỗi trong cả lab, nhưng log của Lambda chỉ có 59 lỗi 400. Access log của HTTP API (Bài 43) cho biết phần còn lại:

```text
$ LG=/aws/apigateway/todo-http bash insights.sh 60 'stats count(*) as n by status, routeKey | sort n desc'
        status        routeKey               n
           200  GET /api/todos             724
           200   GET /api/info             363
           201  POST /api/todos             120
           200   GET /api/burn             114
           401  GET /api/todos              71
           400  POST /api/todos              59
           503   GET /api/burn               7
-- Complete: quét 1458 dòng log, 297366 byte, khớp 1458
```

71 request thiếu token bị JWT authorizer trả `401` ngay ở API Gateway, Lambda không hề được gọi. 7 request timeout hiện ra là `503`. Còn các request tới `/api/todo` (không có route nào khớp) thì không có trong access log lẫn metric `4xx`; tôi gọi lại bằng curl để chắc chắn chúng vẫn nhận `404 {"message":"Not Found"}`. Bài học: khi điều tra lỗi, phải xem log ở đúng tầng. Lỗi xác thực nằm ở API Gateway, lỗi nghiệp vụ nằm ở Lambda.

Ngoài truy vấn, CloudWatch Logs còn có:

- **Live Tail**: xem log mới theo thời gian thực trong console, như `tail -f`.
- **Subscription filter**: đẩy log khớp pattern sang Kinesis Data Streams, Firehose, Lambda hay OpenSearch gần như ngay lập tức.
- **CloudWatch agent** trên EC2 hay máy on-premises: gửi file log (ví dụ `/var/log/nginx/access.log`) và metric hệ điều hành lên CloudWatch.

#### 6. Alarm

##### 6.1. Ba alarm và một nơi nhận thông báo

```hcl
resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "todo-api-errors"
  alarm_description   = "Lambda todo-api có lần chạy lỗi (exception, timeout)"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = var.function_name }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # không có request thì coi là ổn
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_composite_alarm" "api" {
  alarm_name        = "todo-api-unhealthy"
  alarm_description = "API có lỗi hoặc chậm"
  alarm_rule        = "ALARM(${aws_cloudwatch_metric_alarm.errors.alarm_name}) OR ALARM(${aws_cloudwatch_metric_alarm.latency.alarm_name})"
  alarm_actions     = [aws_sns_topic.alerts.arn]
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `period`, `statistic` | Gộp metric theo khoảng thời gian nào, bằng phép tính nào | 60 giây, `Sum` (lỗi) hoặc `p95` (latency) | Metric ít điểm dữ liệu: period dài hơn để tránh nhiễu |
| `evaluation_periods`, `datapoints_to_alarm` | Xét bao nhiêu period gần nhất, cần bao nhiêu period vượt ngưỡng | Lỗi: 1/1, báo ngay; latency: 3/3, chậm 3 phút liên tục mới báo | "M of N" (ví dụ 3 trong 5) để bỏ qua các đợt tăng ngắn |
| `treat_missing_data` | Không có dữ liệu thì coi là gì | `notBreaching`: không có request nghĩa là không lỗi | `breaching` khi việc không có dữ liệu chính là sự cố (job định kỳ ngừng gửi heartbeat) |
| `alarm_actions`, `ok_actions` | Làm gì khi chuyển sang `ALARM`, về `OK` | Gửi SNS topic `todo-alerts` | Thêm Auto Scaling policy, EC2 action (stop, reboot, recover), Systems Manager OpsItem |

SNS topic `todo-alerts` thường được subscribe bằng email, Slack (qua Amazon Q Developer in chat applications) hay PagerDuty. Lab subscribe một hàng đợi SQS để đọc được thông báo bằng CLI. **Composite alarm** kết hợp nhiều alarm bằng `AND`, `OR`, `NOT`: người trực chỉ nhận một thông báo "API có vấn đề" thay vì nhiều thông báo cho cùng một sự cố.

##### 6.2. Alarm trong giai đoạn sự cố

```text
$ for a in todo-api-errors todo-api-latency-p95 todo-api-unhealthy; do aws cloudwatch describe-alarm-history --alarm-name $a --history-item-type StateUpdate --query "AlarmHistoryItems[].[Timestamp, AlarmName, HistorySummary]" --output text; done | sort
2026-12-14T23:11:33.625000+07:00	todo-api-errors	Alarm updated from INSUFFICIENT_DATA to OK
2026-12-14T23:12:36.733000+07:00	todo-api-latency-p95	Alarm updated from INSUFFICIENT_DATA to OK
2026-12-14T23:18:33.625000+07:00	todo-api-errors	Alarm updated from OK to ALARM
2026-12-14T23:19:36.734000+07:00	todo-api-latency-p95	Alarm updated from OK to ALARM
2026-12-14T23:23:33.626000+07:00	todo-api-errors	Alarm updated from ALARM to OK
2026-12-14T23:23:36.734000+07:00	todo-api-latency-p95	Alarm updated from ALARM to OK
$ aws cloudwatch describe-alarm-history --alarm-name todo-api-unhealthy --alarm-types CompositeAlarm --history-item-type StateUpdate --query "AlarmHistoryItems[].[Timestamp, HistorySummary]" --output text
2026-12-14T23:10:57.574000+07:00	Alarm updated from INSUFFICIENT_DATA to OK
2026-12-14T23:18:33.625000+07:00	Alarm updated from OK to ALARM
2026-12-14T23:23:36.734000+07:00	Alarm updated from ALARM to OK
```

- 23:16:24 giai đoạn sự cố bắt đầu; lần timeout đầu tiên xảy ra khoảng 50 giây sau. `todo-api-errors` chuyển sang `ALARM` lúc 23:18:33. Độ trễ khoảng 1,5 phút đến từ việc metric của phút 23:17 phải được ghi xong rồi alarm mới đánh giá.
- `todo-api-latency-p95` cần 3 phút liên tiếp vượt 1.000 ms nên báo muộn hơn, lúc 23:19:36.
- Composite alarm `todo-api-unhealthy` chuyển sang `ALARM` cùng lúc với alarm lỗi, và chỉ một lần dù alarm latency cũng báo sau đó.
- Khoảng 2 phút sau khi traffic sự cố dừng, cả ba về `OK`.

Các thông báo SNS mà hàng đợi nhận được:

```text
$ aws sqs receive-message --queue-url $ALERTS_QUEUE --max-number-of-messages 10 --query "Messages[].Body" --output json | jq -c ".[] | fromjson | {AlarmName, OldStateValue, NewStateValue, StateChangeTime}"   # đọc nhiều lần cho tới khi hết
{"AlarmName":"todo-api-errors","OldStateValue":"INSUFFICIENT_DATA","NewStateValue":"OK","StateChangeTime":"2026-12-14T16:11:33.625+0000"}
{"AlarmName":"todo-api-latency-p95","OldStateValue":"INSUFFICIENT_DATA","NewStateValue":"OK","StateChangeTime":"2026-12-14T16:12:36.733+0000"}
{"AlarmName":"todo-api-errors","OldStateValue":"OK","NewStateValue":"ALARM","StateChangeTime":"2026-12-14T16:18:33.625+0000"}
{"AlarmName":"todo-api-unhealthy","OldStateValue":"OK","NewStateValue":"ALARM","StateChangeTime":"2026-12-14T16:18:33.625+0000"}
{"AlarmName":"todo-api-latency-p95","OldStateValue":"OK","NewStateValue":"ALARM","StateChangeTime":"2026-12-14T16:19:36.734+0000"}
{"AlarmName":"todo-api-errors","OldStateValue":"ALARM","NewStateValue":"OK","StateChangeTime":"2026-12-14T16:23:33.626+0000"}
{"AlarmName":"todo-api-latency-p95","OldStateValue":"ALARM","NewStateValue":"OK","StateChangeTime":"2026-12-14T16:23:36.734+0000"}
$ # Toàn bộ thông báo khi todo-api-errors chuyển sang ALARM (rút gọn trường Trigger)
{
  "AlarmName": "todo-api-errors",
  "AlarmDescription": "Lambda todo-api có lần chạy lỗi (exception, timeout)",
  "AWSAccountId": "111122223333",
  "NewStateValue": "ALARM",
  "NewStateReason": "Threshold Crossed: 1 out of the last 1 datapoints [2.0 (14/12/26 16:17:00)] was greater than or equal to the threshold (1.0) (minimum 1 datapoint for OK -> ALARM transition).",
  "StateChangeTime": "2026-12-14T16:18:33.625+0000",
  "Region": "Asia Pacific (Singapore)",
  "AlarmArn": "arn:aws:cloudwatch:ap-southeast-1:111122223333:alarm:todo-api-errors",
  "OldStateValue": "OK",
  "Trigger": {
    "MetricName": "Errors",
    "Namespace": "AWS/Lambda",
    "Statistic": "SUM",
    "Dimensions": [
      {
        "value": "todo-api",
        "name": "FunctionName"
      }
    ],
    "Period": 60,
    "EvaluationPeriods": 1,
    "ComparisonOperator": "GreaterThanOrEqualToThreshold",
    "Threshold": 1.0,
    "TreatMissingData": "notBreaching"
  }
}
```

`NewStateReason` cho biết alarm chuyển trạng thái vì metric của phút 16:17 UTC có giá trị 2 (2 lần timeout), vượt ngưỡng 1. Composite alarm không có `ok_actions` nên không gửi thông báo khi hồi phục.

![Trang alarm todo-api-latency-p95: đường p95 vượt ngưỡng 1.000 ms khoảng 16:16 tới 16:21 UTC, thanh trạng thái có đoạn đỏ In alarm](/assets/images/post_376/console-01-alarm.jpg)

#### 7. Dashboard

Dashboard `todo-api` được khai báo bằng Terraform (`infra/observe/dashboard.tf`), mỗi widget là một khối JSON. Ví dụ widget latency có đường ngưỡng của alarm:

```hcl
      {
        type = "metric", x = 8, y = 0, width = 8, height = 6
        properties = {
          title  = "Latency HTTP API (ms)"
          region = var.region
          period = 60
          view   = "timeSeries"
          metrics = [
            concat(["AWS/ApiGateway", "Latency"], local.api_dims, [{ stat = "p50", label = "p50" }]),
            concat(["AWS/ApiGateway", "Latency"], local.api_dims, [{ stat = "p95", label = "p95" }]),
          ]
          annotations = { horizontal = [{ label = "Ngưỡng alarm p95", value = var.latency_p95_ms }] }
        }
      },
```

Sáu widget: request và lỗi của API, latency p50/p95, trạng thái alarm, metric của Lambda, custom metric `TodoApp`, và bảng kết quả Logs Insights. Dựng dashboard bằng code thay vì kéo thả có lợi là dashboard được review và tái tạo cùng hạ tầng, và đổi `ApiId` khi dựng lại API không làm hỏng dashboard.

![Dashboard todo-api trong khoảng 16:08 tới 16:30 UTC: số request giảm và p95 tăng vọt trong giai đoạn sự cố, Errors của Lambda lên 2, custom metric Timeout tăng, bảng Logs Insights đếm request theo path và status](/assets/images/post_376/console-02-dashboard.jpg)

Ba dashboard đầu tiên (tối đa 50 metric mỗi dashboard) miễn phí; sau đó 3 USD mỗi dashboard-tháng.

#### 8. X-Ray: theo một request qua các dịch vụ

##### 8.1. Đọc một trace

Mỗi request có một **trace id** (`Root=1-...` trong dòng log `platform.start`). Cây segment của request `POST /api/todos` đầu tiên trong một môi trường thực thi mới (script `trace-tree.py` gọi `batch-get-traces`):

```text
$ python3 trace-tree.py 1-6b2014c9-3710ae1653cacd5d6087d22e   # POST đầu tiên của môi trường thực thi: chưa có kết nối tới DynamoDB
todo-api               AWS::Lambda                 143.0 ms 
todo-api               AWS::Lambda::Function       181.7 ms 
  Overhead                                            44.3 ms 
todo-api                                           132.1 ms 
  DynamoDB                                           131.3 ms PutItem
```

- Segment `AWS::Lambda` là dịch vụ Lambda nhận và điều phối request; `AWS::Lambda::Function` là môi trường thực thi chạy function. `Overhead` là phần việc của Lambda sau khi handler trả kết quả.
- Segment thứ ba, `todo-api` không có origin, là span do OpenTelemetry tạo cho handler. Bên trong, subsegment `DynamoDB` `PutItem` chiếm 131 ms trên tổng 132 ms: gần như toàn bộ thời gian là chờ DynamoDB, vì đây là lời gọi đầu tiên, phải mở kết nối TLS mới.

![Trace của request POST /api/todos trong console CloudWatch: bản đồ Client, Lambda Context, Lambda Function, todo-api, DynamoDB, và bảng segment với thời gian từng phần](/assets/images/post_376/console-03-trace.jpg)

So với một request `POST` khi môi trường đã ấm, và một request bị timeout:

```text
$ aws xray get-trace-summaries --start-time $(( $(date +%s) - 3600 )) --end-time $(date +%s) --filter-expression "responsetime > 9" --query "TraceSummaries[].[Id, ResponseTime, HasError, HasFault]" --output text
1-6b201684-11b5e71804501e3236bef11e	10.005	True	False
1-6b2016b2-263da0c90532ff591384b6dd	10.015	True	False
1-6b2016da-7c63457f78ce619e40035f8f	10.027	True	False
1-6b201706-570831070328a10b79ee80a7	10.015	True	False
1-6b201733-0b84086b6575992047519b73	10.007	True	False
1-6b20175e-72e4793d06a1603f106a6b61	10.007	True	False
1-6b201789-119198727ff7eb2b3109c5eb	10.012	True	False
$ python3 trace-tree.py 1-6b2016b2-263da0c90532ff591384b6dd   # một request bị timeout
todo-api               AWS::Lambda               10015.0 ms  error
todo-api               AWS::Lambda::Function     10000.0 ms  error
$ python3 trace-tree.py 1-6b2017ee-5211a7a2145754556ec319d8   # một request POST bình thường (môi trường đã ấm)
todo-api               AWS::Lambda                  27.0 ms 
todo-api               AWS::Lambda::Function        39.2 ms 
  Overhead                                            18.2 ms 
todo-api                                             5.4 ms 
  DynamoDB                                             4.8 ms PutItem
```

- Request ấm: `PutItem` chỉ còn 4,8 ms vì kết nối được dùng lại, cả request khoảng 40 ms.
- Request timeout: trace có `HasError = True`, hai segment của Lambda đều kết thúc ở khoảng 10.000 ms với cờ `error`, nhưng **không có** span của OpenTelemetry: tiến trình bị dừng trước khi kịp gửi span. Đây là lý do nên kết hợp trace với log và metric: metric filter `LambdaTimeouts` và dòng `platform.report` vẫn ghi nhận được các request này.

X-Ray phân biệt `error` (lỗi 4xx hoặc lỗi được đánh dấu là lỗi phía client) và `fault` (lỗi 5xx phía server). Lambda đánh dấu timeout là `error` của function, nên filter `fault = true` không tìm thấy các request này; filter `responsetime > 9` hoặc `error = true` thì có.

##### 8.2. Những điều cần biết thêm về X-Ray

- **Sampling**: mặc định X-Ray ghi request đầu tiên mỗi giây và 5% các request sau đó, để giới hạn chi phí. Sampling rule cho phép ghi nhiều hơn với route quan trọng.
- **HTTP API không hỗ trợ X-Ray**, REST API thì có (bật trên stage). Vì vậy trace của lab bắt đầu từ Lambda chứ không từ API Gateway.
- **Trace map** (service map) vẽ các dịch vụ và lời gọi giữa chúng, tô màu theo tỉ lệ lỗi: nhìn vào là biết dịch vụ nào đang có vấn đề.
- **Annotation** là cặp khoá-giá trị được đánh index, dùng được trong filter expression (ví dụ `annotation.customer_tier = "gold"`); **metadata** thì không được index.
- CloudWatch **Application Signals** và **Transaction Search** dựng trên cùng dữ liệu OpenTelemetry, tính sẵn các chỉ số theo dịch vụ và theo operation. Lab không bật hai tính năng này.

#### 9. Các phần của CloudWatch cho đề thi

| Tính năng | Dùng để |
|---|---|
| CloudWatch agent | Gửi metric bên trong hệ điều hành (memory, disk, số tiến trình) và file log từ EC2 hay máy on-premises. EC2 **không** có sẵn metric memory và disk vì AWS không nhìn vào bên trong máy ảo |
| Detailed monitoring | Metric EC2 mỗi 1 phút thay vì 5 phút |
| Alarm action cho EC2 | Stop, terminate, reboot, recover instance khi status check lỗi |
| Subscription filter, export task | Đưa log sang Kinesis, Firehose, Lambda, OpenSearch; xuất log sang S3 |
| Metric stream | Đẩy metric liên tục sang Firehose (tới S3, Datadog, Splunk...) |
| Contributor Insights | Tìm "top N" trong log: IP gọi nhiều nhất, URL lỗi nhiều nhất |
| Synthetics canary | Script chạy định kỳ giả lập người dùng gọi API hay mở trang web, phát hiện lỗi trước người dùng thật |
| RUM | Đo trải nghiệm thật của người dùng trên trình duyệt |
| Cross-account observability | Một tài khoản giám sát xem metric, log, trace của nhiều tài khoản khác |
| Anomaly detection | Alarm theo dải giá trị "bình thường" học từ lịch sử thay vì ngưỡng cố định |

EventBridge trước đây có tên **CloudWatch Events**; đề cũ đôi khi vẫn dùng tên này cho rule chạy theo lịch hoặc phản ứng với sự kiện.

#### 10. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** Chạy trước khi dọn tài nguyên:

```text
$ bash lab/observe-47/check-47.sh
PASS  1. Log group /aws/lambda/todo-api giữ log 7 ngày
PASS  2. Namespace TodoApp có 4 custom metric (PutMetricData, EMF, metric filter)
PASS  3. Metric filter đếm được 7 lần Lambda timeout
PASS  4. Alarm todo-api-errors đã từng ALARM, hai alarm hiện về OK
PASS  5. Dashboard todo-api có 6 widget
PASS  6. X-Ray có 735 trace đi qua DynamoDB
Kết quả: 6 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Thêm alarm `breaching` khi metric `TodosCreated` không có dữ liệu trong 10 phút (giả lập "không còn ai tạo được todo"). Viết câu Logs Insights tìm 5 người dùng (`owner`) gọi API nhiều nhất từ access log và thêm vào dashboard.

**Mức 3, trả lời không cần console.** Vì sao alarm latency dùng 3/3 period còn alarm lỗi dùng 1/1? Request timeout có trong metric nào, log nào, trace nào? Vì sao không nên đặt user id làm dimension của custom metric?

#### 11. Dọn tài nguyên

Stack `infra/observe` (metric filter, 3 alarm, SNS topic, hàng đợi, dashboard) bị xoá ngay sau bài:

```text
$ terraform -chdir=infra/observe destroy
aws_cloudwatch_log_metric_filter.timeouts: Destruction complete after 0s
aws_sns_topic_subscription.inbox: Destruction complete after 0s
aws_cloudwatch_log_metric_filter.client_errors: Destruction complete after 0s
aws_cloudwatch_dashboard.api: Destruction complete after 1s
aws_cloudwatch_composite_alarm.api: Destruction complete after 0s
aws_cloudwatch_metric_alarm.errors: Destruction complete after 0s
aws_cloudwatch_metric_alarm.latency: Destruction complete after 0s
aws_sqs_queue_policy.inbox: Destruction complete after 25s
aws_sns_topic.alerts: Destruction complete after 0s
aws_sqs_queue.alerts_inbox: Destruction complete after 43s
Apply complete! Resources: 0 added, 0 changed, 10 destroyed.
```

Custom metric không xoá được bằng API: metric không nhận dữ liệu mới sẽ tự biến mất khỏi console sau 2 tuần (dữ liệu cũ còn truy vấn được tới 15 tháng), và chỉ bị tính phí trong những giờ có dữ liệu. Trace của X-Ray được giữ 30 ngày rồi tự xoá. Các stack app (`dynamodb`, `auth`, `lambda`, `apigw`) được giữ lại cho Bài 48; khi không có request, Lambda, HTTP API và DynamoDB on-demand gần như không tốn tiền.

#### Tóm tắt

- Metric cho biết hệ thống có ổn không, log cho biết chuyện gì đã xảy ra, trace cho biết thời gian tiêu vào đâu; alarm báo khi có vấn đề, dashboard gom mọi thứ ở một chỗ.
- Dịch vụ AWS tự gửi metric vào namespace `AWS/...`. Với latency, dùng percentile (`p95`, `p99`) thay vì `Average`. EC2 không có sẵn metric memory và disk: cần CloudWatch agent.
- Custom metric có ba cách: `PutMetricData`, Embedded Metric Format (dòng log JSON có khoá `_aws`), metric filter trên log group. Tránh dimension có quá nhiều giá trị.
- Luôn đặt retention cho log group. Logs Insights truy vấn log theo dữ liệu quét; lỗi xác thực nằm ở log của API Gateway, không phải của Lambda.
- Alarm có period, statistic, số period cần vượt ngưỡng, cách xử lý dữ liệu thiếu và hành động (SNS, Auto Scaling, EC2 action). Composite alarm gộp nhiều alarm để giảm thông báo trùng.
- X-Ray active tracing cho Lambda chỉ thấy tới ranh giới function; thêm OpenTelemetry (layer ADOT) để thấy lời gọi DynamoDB. HTTP API không hỗ trợ X-Ray, REST API có. Request bị timeout có thể thiếu span, nên luôn đối chiếu với log và metric.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Theo dõi memory, disk của EC2 | CloudWatch agent (metric tuỳ chỉnh từ hệ điều hành) |
| Metric EC2 mỗi phút thay vì 5 phút | Detailed monitoring |
| Tự khởi động lại EC2 khi status check lỗi | CloudWatch alarm với EC2 action (reboot, recover) |
| Đếm số lần xuất hiện một chuỗi lỗi trong log, báo động | Metric filter + alarm |
| Gửi log thời gian thực sang hệ thống khác | Subscription filter (Kinesis, Firehose, Lambda, OpenSearch) |
| Giữ log lâu dài, chi phí thấp | Retention + export sang S3 (lifecycle sang Glacier) |
| Tìm nguyên nhân chậm trong ứng dụng nhiều service | AWS X-Ray (trace, service map) |
| Ai đã xoá bucket, ai đổi security group | CloudTrail |
| Tài nguyên có tuân thủ quy tắc cấu hình không, cấu hình thay đổi thế nào | AWS Config |
| Giảm thông báo trùng từ nhiều alarm | Composite alarm |
| Phát hiện lỗi trang web trước người dùng | CloudWatch Synthetics canary |
| Xem metric của nhiều tài khoản ở một nơi | CloudWatch cross-account observability |

#### Câu hỏi ôn tập

**1.** Một ứng dụng chạy trên EC2 thỉnh thoảng bị chậm. Đội vận hành muốn báo động khi memory dùng trên 80%, nhưng không tìm thấy metric memory trong namespace `AWS/EC2`. Vì sao, và làm gì?

<details markdown="1"><summary>Đáp án</summary>
CloudWatch chỉ thấy những gì hypervisor đo được từ bên ngoài máy ảo (CPU, network, disk I/O ở mức thiết bị, status check), không thấy memory hay dung lượng disk bên trong hệ điều hành. Cài **CloudWatch agent** trên instance (cấu hình có thể lưu trong Parameter Store, cài bằng Systems Manager), agent gửi metric `mem_used_percent`, `disk_used_percent` vào namespace `CWAgent`; rồi tạo alarm trên metric đó.
</details>

**2.** API trả về lỗi 5xx khoảng 1% số request, nhưng latency trung bình vẫn ổn. Người dùng phàn nàn có lúc phải chờ rất lâu. Nên tạo alarm như thế nào?

<details markdown="1"><summary>Đáp án</summary>
Alarm latency dùng percentile (`p95` hoặc `p99`) thay vì `Average`, vì trung bình bị số đông request nhanh kéo xuống. Thêm alarm trên metric `5xx` (hoặc tỉ lệ `5xx / Count` bằng metric math), dùng "M of N" datapoint để tránh báo vì một đợt tăng ngắn, và gộp hai alarm bằng composite alarm để người trực nhận một thông báo cho một sự cố.
</details>

**3.** Một hàm Lambda thỉnh thoảng bị timeout. Đội phát triển muốn biết số lần timeout mỗi giờ mà không sửa code. Làm thế nào?

<details markdown="1"><summary>Đáp án</summary>
Tạo **metric filter** trên log group của function, khớp dòng báo cáo của Lambda có trạng thái timeout (với log format JSON là `platform.report` có `record.status = "timeout"`; với log dạng text là chuỗi `Task timed out`), rồi tạo alarm trên metric đó. Metric `Errors` có sẵn của Lambda cũng đếm timeout nhưng gộp chung với exception.
</details>

**4.** Ứng dụng gồm API Gateway REST API, nhiều Lambda và DynamoDB. Một số request mất vài giây nhưng không rõ ở bước nào. Dùng dịch vụ nào và cần bật gì?

<details markdown="1"><summary>Đáp án</summary>
AWS X-Ray: bật tracing trên stage của REST API và active tracing trên các function, instrument lời gọi SDK (OpenTelemetry/ADOT, hoặc X-Ray SDK với hệ thống cũ). Trace cho thấy thời gian của từng segment và subsegment (Lambda, DynamoDB), service map cho thấy dịch vụ nào có lỗi hay chậm. CloudTrail không phù hợp vì nó ghi lời gọi API quản lý của AWS, không đo thời gian request của ứng dụng.
</details>

**5.** Công ty phải giữ log ứng dụng 7 năm để kiểm toán nhưng chỉ cần truy vấn log của 30 ngày gần nhất. Thiết kế nào rẻ nhất?

<details markdown="1"><summary>Đáp án</summary>
Đặt retention 30 ngày cho log group để truy vấn bằng Logs Insights; đồng thời đưa log sang S3 bằng subscription filter tới Firehose (hoặc export task định kỳ), rồi dùng S3 lifecycle chuyển sang S3 Glacier Deep Archive và xoá sau 7 năm. Lưu 7 năm trong CloudWatch Logs đắt hơn nhiều so với Glacier Deep Archive. Cần truy vấn log cũ thì dùng Athena trên S3 (Bài 46).
</details>

Bài 48 đi sâu vào Infrastructure as Code: chuyển state của Terraform lên S3, tách code thành module, và so sánh với CloudFormation, dịch vụ IaC của AWS mà đề thi hay hỏi.
