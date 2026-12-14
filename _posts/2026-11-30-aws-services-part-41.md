---
layout: post
title:  "358. AWS cho backend developer (Bài 41: Lambda phần 1: tạo function, runtime, handler, memory, timeout, biến môi trường, layer)."
date:   2026-11-30 14:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Lambda, Serverless, Python, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 41
---
Bài 39 và 40 chạy todo API trong container trên ECS Fargate: task chạy liên tục, kể cả lúc không có request nào, và bạn trả tiền cho từng giây task chạy. Với một API ít người dùng, phần lớn thời gian đó là thời gian chờ. **AWS Lambda** đi theo hướng khác: bạn đưa lên một hàm, AWS chỉ chạy hàm đó khi có sự kiện gọi tới (một HTTP request, một message trong hàng đợi, một file mới trên S3), và chỉ tính tiền cho thời gian hàm thật sự chạy.

Bài này là phần đầu của chuỗi serverless (Bài 41 tới 46). Tôi tạo một function bằng cả ba cách: console, CLI và Terraform, đi qua từng tham số của function, rồi chuyển todo API sang Lambda: phần đọc ghi DynamoDB tách thành một layer dùng chung, gọi qua Function URL. Cuối bài là ba thí nghiệm đo trên function thật: cold start tốn bao lâu, memory ảnh hưởng tới tốc độ và chi phí ra sao, và chuyện gì xảy ra khi hàm chạy quá timeout.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu vòng đời môi trường thực thi của Lambda (init, invoke, cold start, warm start); tạo function trên console, bằng CLI và Terraform; chọn runtime, kiến trúc, handler, memory, timeout, ephemeral storage, biến môi trường, execution role, cấu hình log; đóng gói code dùng chung thành layer; gọi function qua Function URL; đọc log JSON và dòng report để đo cold start; chọn memory dựa trên số đo.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** gần như 0. Free tier của Lambda có 1 triệu request và 400.000 GB-giây mỗi tháng; cả bài dùng chưa tới 1.000 request.
> - **Cần có:** bảng DynamoDB `todos` (Bài 32, stack `infra/dynamodb`), AWS CLI đăng nhập bằng profile SSO (Bài 3).
> - **Đề thi SAA-C03:** Lambda xuất hiện ở cả bốn domain. Đề hay hỏi: giới hạn của Lambda (15 phút, 10 GB memory), khi nào nên dùng Lambda thay EC2 hay container, memory quyết định CPU, biến môi trường và bí mật, layer, cold start.

> **Thuật ngữ trong bài**
> - **Function**: code và cấu hình của bạn (runtime, handler, memory, timeout, role...). Một function có thể chạy trên nhiều môi trường thực thi cùng lúc.
> - **Handler**: hàm Lambda gọi cho mỗi sự kiện, nhận `event` (dữ liệu sự kiện) và `context` (thông tin về lần gọi).
> - **Execution environment** (môi trường thực thi): một microVM Firecracker chạy runtime và code của bạn. Mỗi môi trường xử lý một request tại một thời điểm.
> - **Cold start**: lần gọi phải tạo môi trường mới, chạy giai đoạn init (tải code, khởi động runtime, chạy code ngoài handler) trước khi gọi handler.
> - **Warm start**: lần gọi dùng lại một môi trường đã có sẵn, bỏ qua init.
> - **Layer**: file zip chứa thư viện hoặc code dùng chung, được giải nén vào `/opt` của môi trường thực thi.
> - **Function URL**: endpoint HTTPS riêng của một function, không cần API Gateway.

#### 1. Lambda chạy code của bạn như thế nào

##### 1.1. Vòng đời của môi trường thực thi

Khi một sự kiện tới mà không có môi trường nào rảnh, Lambda tạo một môi trường mới và chạy ba giai đoạn:

1. **Init**: tải code (và layer), khởi động runtime Python, rồi chạy toàn bộ code ở cấp module: các dòng `import`, biến toàn cục, việc tạo client như `boto3.client("dynamodb")`. Giai đoạn này tối đa 10 giây.
2. **Invoke**: gọi handler với event. Handler chạy tối đa bằng `timeout` của function.
3. **Shutdown**: khi môi trường không được dùng một thời gian, Lambda dừng nó. Bạn không điều khiển được lúc nào việc này xảy ra.

Sau lần gọi đầu, môi trường được giữ lại. Request tiếp theo tới, nếu môi trường đang rảnh, Lambda gọi thẳng handler mà không chạy init: đó là warm start. Mọi thứ ở cấp module (client đã tạo, kết nối đã mở, dữ liệu đã nạp, file trong `/tmp`) còn nguyên. Vì vậy quy tắc đầu tiên khi viết Lambda là: **việc tốn kém và dùng lại được thì đặt ngoài handler**.

Mỗi môi trường chỉ xử lý **một request tại một thời điểm**. Nếu 10 request tới cùng lúc, Lambda cần 10 môi trường. Số môi trường chạy đồng thời gọi là **concurrency**; giới hạn concurrency và cách điều khiển nó là chủ đề của Bài 42.

##### 1.2. Cách tính tiền

Lambda tính hai thứ:

- **Số request**: 0,20 USD cho mỗi triệu request.
- **Thời gian chạy theo GB-giây**: memory cấu hình (GB) nhân thời gian chạy (giây, làm tròn lên mili giây). Ở Singapore, kiến trúc arm64 giá 0,0000133334 USD mỗi GB-giây, x86_64 giá 0,0000166667 USD (đắt hơn khoảng 25%).

Thời gian được tính gồm cả giai đoạn init của lần cold start: mục 6 cho thấy dòng report có `billedDurationMs` bằng thời gian handler cộng thời gian init. Free tier mỗi tháng có 1 triệu request và 400.000 GB-giây, đủ cho một API nhỏ chạy gần như miễn phí.

##### 1.3. Lambda so với container trên ECS

| | Lambda | ECS Fargate |
|---|---|---|
| Đơn vị triển khai | Hàm (zip tới 250 MB giải nén, hoặc container image tới 10 GB) | Container image |
| Chạy khi nào | Chỉ khi có sự kiện | Liên tục |
| Thời gian một lần chạy | Tối đa 15 phút | Không giới hạn |
| Scale | Tự động, theo từng request | Auto scaling theo metric, đơn vị là task |
| Trả tiền | Theo request và GB-giây | Theo vCPU và GB mỗi giây task chạy |
| Trạng thái | Không có trạng thái giữa các lần gọi (chỉ cache trong môi trường) | Process chạy lâu, giữ được kết nối, cache trong bộ nhớ |
| Hợp với | API tải không đều, xử lý sự kiện, job ngắn | API tải đều và cao, kết nối lâu (WebSocket), job dài |

Không có lựa chọn nào luôn rẻ hơn. Lambda rẻ khi phần lớn thời gian không có request. Khi API bận liên tục, chi phí GB-giây vượt qua chi phí một task chạy suốt ngày.

#### 2. Tạo function trên console

Cách nhanh nhất để thấy đủ các lựa chọn là mở form tạo function trên console. Vào **Lambda → Functions → Create function**. Console hiện gọi trang này là **Create Event Function**: bên cạnh function thông thường (chạy khi có sự kiện), Lambda còn có các kiểu chạy khác, nhưng series chỉ dùng kiểu này.

![Form tạo function: tên và nguồn runtime](/assets/images/post_358/console-01-create.jpg)

Ba cách bắt đầu ở đầu form:

- **Author from scratch**: một hàm Hello World cho runtime bạn chọn. Lab dùng cách này.
- **Use a blueprint**: mẫu có sẵn cho các tình huống hay gặp (xử lý file S3, đọc stream DynamoDB...), kèm cấu hình trigger.
- **Container image**: function đóng gói bằng container image trên ECR thay vì file zip. Hợp khi thư viện lớn hơn giới hạn 250 MB của zip, hoặc khi đội đã có quy trình build image.

**Runtime source** cho chọn giữa runtime do AWS quản lý (AWS vá bảo mật và cập nhật phiên bản nhỏ), hoặc custom runtime do bạn hay người khác tự đóng gói. Bên dưới, ô **Runtime** chọn ngôn ngữ và phiên bản:

![Runtime, quyền và các tuỳ chọn riêng](/assets/images/post_358/console-02-runtime.jpg)

Lab chọn **Python 3.15**, phiên bản Python mới nhất Lambda đang hỗ trợ. Dòng **Permissions** nói rõ hành vi mặc định: console sẽ tạo một execution role chỉ có quyền ghi log vào CloudWatch Logs.

Hai công tắc trong **Custom settings** là các tính năng mới của Lambda, series không dùng:

- **Durable execution**: function chạy một quy trình nhiều bước, có thể chờ nhiều giờ hay nhiều ngày; Lambda lưu lại kết quả từng bước để chạy tiếp sau lỗi hay sau khi chờ, một phần việc trước đây cần Step Functions (Bài 46).
- **EC2 capacity provider**: chạy function trên loại EC2 bạn chọn thay vì hạ tầng serverless mặc định, để dùng phần cứng riêng hoặc tận dụng Savings Plans cho tải đều.

Biểu tượng cạnh một công tắc nghĩa là tuỳ chọn đó chỉ chọn được lúc tạo, không đổi được sau. Mở **Additional settings**:

![Additional settings](/assets/images/post_358/console-03-additional.jpg)

| Tuỳ chọn | Nghĩa là gì | Lab chọn |
|---|---|---|
| ARM64 architecture | Chạy trên Graviton (arm64) thay vì x86_64. Rẻ hơn khoảng 20% mỗi GB-giây và thường nhanh hơn với cùng memory | Bật |
| Custom execution role | Dùng role có sẵn thay vì để console tạo role mới | Tắt (để console tạo) |
| Function URL | Gắn ngay một endpoint HTTPS | Tắt (mục 5 làm bằng Terraform) |
| Tenant isolation mode | Mỗi tenant (khách hàng của ứng dụng SaaS) có môi trường thực thi riêng, không dùng chung với tenant khác | Tắt |
| VPC | Cho function truy cập tài nguyên trong subnet private (RDS, ElastiCache) | Tắt (Bài 42) |
| Code signing | Chỉ cho deploy code đã ký bằng profile trong AWS Signer | Tắt |
| Encryption with AWS KMS | Mã hoá gói code và biến môi trường bằng customer managed key thay vì key của AWS | Tắt |
| Tags | Gắn tag | `Project=aws-lab` |

Bấm **Create Event Function**. Sau vài giây, trang function hiện ra với code mẫu trong trình soạn thảo trên trình duyệt:

![Code mẫu của function vừa tạo](/assets/images/post_358/console-04-code.jpg)

Code mẫu có đủ cấu trúc của một handler Python: file `lambda_function.py`, hàm `lambda_handler(event, context)`, trả về một dict. Nút **Deploy** lưu code đã sửa, **Test** gọi function với một event mẫu.

Console đã chọn những giá trị mặc định nào? Đọc lại bằng CLI:

```text
$ aws lambda get-function-configuration --function-name hello-console \
    --query "{Runtime:Runtime, Handler:Handler, Arch:Architectures, MemorySize:MemorySize, Timeout:Timeout, EphemeralStorage:EphemeralStorage.Size, Role:Role, CodeSize:CodeSize, Logging:LoggingConfig, PackageType:PackageType}"
{
    "Runtime": "python3.15",
    "Handler": "lambda_function.lambda_handler",
    "Arch": [
        "arm64"
    ],
    "MemorySize": 128,
    "Timeout": 3,
    "EphemeralStorage": 512,
    "Role": "arn:aws:iam::111122223333:role/service-role/hello-console-role-nzt4z17t",
    "CodeSize": 299,
    "Logging": {
        "LogFormat": "Text",
        "LogGroup": "/aws/lambda/hello-console"
    },
    "PackageType": "Zip"
}
```

Mặc định: 128 MB memory, timeout 3 giây, 512 MB `/tmp`, log dạng `Text` vào log group `/aws/lambda/hello-console`. Handler `lambda_function.lambda_handler` nghĩa là: file `lambda_function.py`, hàm `lambda_handler`. Role được tạo dưới đường dẫn `service-role/` với một hậu tố ngẫu nhiên, kèm một customer managed policy cũng do console tạo:

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Action": "logs:CreateLogGroup",
            "Resource": "arn:aws:logs:ap-southeast-1:111122223333:*"
        },
        {
            "Effect": "Allow",
            "Action": [
                "logs:CreateLogStream",
                "logs:PutLogEvents"
            ],
            "Resource": [
                "arn:aws:logs:ap-southeast-1:111122223333:log-group:/aws/lambda/hello-console:*"
            ]
        }
    ]
}
```

Policy này giới hạn đúng log group của function. Nhưng khi xoá function trên console, role và policy này **không** bị xoá theo. Sau vài lần thử, tài khoản sẽ có hàng loạt role `xxx-role-abc123` không ai dùng. Đây là một lý do để tạo role bằng Terraform.

Gọi function hai lần liên tiếp bằng CLI, kèm `--log-type Tail` để nhận 4 KB log cuối của lần gọi:

```text
$ aws lambda invoke --function-name hello-console --payload '{"name": "todo"}' --cli-binary-format raw-in-base64-out \
    --log-type Tail out.json --query LogResult --output text | base64 -d; cat out.json
[tls-profile] applied 'aws' -> /var/runtime/tls-profiles/commercial-2025.conf
START RequestId: 8527bd23-0d84-45d1-812e-3fe9bc94bf7b Version: $LATEST
END RequestId: 8527bd23-0d84-45d1-812e-3fe9bc94bf7b
REPORT RequestId: 8527bd23-0d84-45d1-812e-3fe9bc94bf7b	Duration: 1.98 ms	Billed Duration: 81 ms	Memory Size: 128 MB	Max Memory Used: 34 MB	Init Duration: 78.44 ms	
{"statusCode": 200, "body": "\"Hello from Lambda!\""}
$ aws lambda invoke --function-name hello-console --payload '{"name": "todo"}' --cli-binary-format raw-in-base64-out \
    --log-type Tail out.json --query LogResult --output text | base64 -d; cat out.json
START RequestId: 22f080d8-c4b1-4393-8472-ed6cf816c0de Version: $LATEST
END RequestId: 22f080d8-c4b1-4393-8472-ed6cf816c0de
REPORT RequestId: 22f080d8-c4b1-4393-8472-ed6cf816c0de	Duration: 1.72 ms	Billed Duration: 2 ms	Memory Size: 128 MB	Max Memory Used: 34 MB	
{"statusCode": 200, "body": "\"Hello from Lambda!\""}
```

Dòng `REPORT` là thứ cần đọc kỹ nhất khi làm Lambda:

- Lần 1 có **`Init Duration: 78.44 ms`**: đây là cold start. Handler chỉ chạy 1,98 ms nhưng **`Billed Duration`** là 81 ms, vì thời gian init được tính tiền.
- Lần 2 không có `Init Duration`: warm start, dùng lại môi trường của lần 1. Billed 2 ms.
- `Max Memory Used: 34 MB` trên 128 MB cấu hình: memory thừa nhiều, nhưng mục 7 sẽ cho thấy chọn memory theo lượng RAM dùng là chưa đủ.

Xong phần console, xoá function cùng role, policy và log group mà console đã tạo (log group không tự xoá khi xoá function).

#### 3. Tạo function bằng CLI

Bằng CLI, bạn phải tự làm những việc console đã làm ngầm: tạo role, đóng gói code, rồi tạo function. Code thử nghiệm `hello.py`:

```python
import json
import os


def handler(event, context):
    name = event.get("name", "world")
    return {"message": f"Xin chào {name}", "stage": os.environ.get("STAGE", "dev"),
            "request_id": context.aws_request_id,
            "remaining_ms": context.get_remaining_time_in_millis()}
```

`context` cho biết thông tin về lần gọi: `aws_request_id` là id duy nhất của request (dùng để tìm log), `get_remaining_time_in_millis()` là thời gian còn lại trước khi bị timeout.

Role cần trust policy cho phép dịch vụ Lambda nhận role (`trust.json`):

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Service": "lambda.amazonaws.com"},
    "Action": "sts:AssumeRole"
  }]
}
```

```text
$ aws iam create-role --role-name hello-cli-role --assume-role-policy-document file://trust.json \
    --tags Key=Project,Value=aws-lab --query Role.Arn --output text
arn:aws:iam::111122223333:role/hello-cli-role
$ aws iam attach-role-policy --role-name hello-cli-role \
    --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
$ zip hello.zip hello.py
  adding: hello.py (deflated 34%)
```

`AWSLambdaBasicExecutionRole` là AWS managed policy cho phép tạo log group, log stream và ghi log vào **mọi** log group trong tài khoản: tiện cho thử nghiệm, nhưng rộng hơn policy mà console tạo.

```text
$ aws lambda create-function --function-name hello-cli \
    --runtime python3.15 --architectures arm64 --handler hello.handler \
    --role arn:aws:iam::111122223333:role/hello-cli-role --zip-file fileb://hello.zip \
    --memory-size 256 --timeout 10 --environment "Variables={STAGE=lab}" \
    --logging-config LogFormat=JSON,ApplicationLogLevel=INFO,SystemLogLevel=WARN \
    --tags Project=aws-lab --query "{State:State, StateReason:StateReason, LastUpdateStatus:LastUpdateStatus}"
{
    "State": "Pending",
    "StateReason": "The function is being created.",
    "LastUpdateStatus": null
}
$ aws lambda wait function-active-v2 --function-name hello-cli
$ aws lambda invoke --function-name hello-cli --payload '{"name": "Lambda"}' --cli-binary-format raw-in-base64-out out.json; cat out.json
{
    "StatusCode": 200,
    "ExecutedVersion": "$LATEST"
}
{"message": "Xin chào Lambda", "stage": "lab", "request_id": "1977b94c-3ed1-4919-8d3d-32e03f2c83f0", "remaining_ms": 9999}
```

Vài điểm trong lệnh `create-function`:

- `--zip-file fileb://` đẩy zip trực tiếp, tối đa 50 MB. Zip lớn hơn phải tải lên S3 trước rồi dùng `--code S3Bucket=...,S3Key=...`.
- Function vừa tạo ở trạng thái `Pending` trong vài giây. Gọi ngay lúc đó sẽ lỗi, nên script và pipeline cần `aws lambda wait function-active-v2`. Sau mỗi lần sửa code hay cấu hình cũng vậy: `LastUpdateStatus` là `InProgress` cho tới khi xong, dùng `wait function-updated-v2`.
- `--logging-config` chọn log dạng JSON và mức log, giải thích ở mục 6.
- Biến môi trường `STAGE=lab` hiện trong kết quả. `remaining_ms` là 9999: timeout 10 giây, handler mới chạy 1 ms.

Dọn function thử:

```text
$ aws lambda delete-function --function-name hello-cli
{
    "StatusCode": 204
}
$ aws logs delete-log-group --log-group-name /aws/lambda/hello-cli
$ aws iam detach-role-policy --role-name hello-cli-role --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
$ aws iam delete-role --role-name hello-cli-role
```

#### 4. Các tham số của một function

Bảng dưới gom mọi tham số cấu hình của function và giới hạn của chúng. Phần lớn đổi được bất cứ lúc nào bằng `update-function-configuration`; mỗi lần đổi, các môi trường cũ bị bỏ và request sau đó sẽ cold start.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Runtime | Ngôn ngữ và phiên bản (Python, Node.js, Java, .NET, Ruby; Go và Rust dùng runtime `provided.al2023`) | `python3.15` | Khi runtime sắp hết hỗ trợ: AWS ngừng vá và sau đó chặn tạo, sửa function dùng runtime cũ |
| Architecture | `x86_64` hoặc `arm64` (Graviton) | `arm64` | Thư viện chỉ có bản build cho x86_64 |
| Handler | `<file>.<hàm>` mà Lambda gọi | `handler.lambda_handler` | Đổi tên file hoặc hàm |
| Memory | 128 tới 10.240 MB. CPU cấp tỉ lệ thuận: 1.769 MB tương ứng 1 vCPU, tối đa 6 vCPU | 256 MB | Đo như mục 7 rồi chọn |
| Timeout | Thời gian tối đa của một lần gọi, 1 tới 900 giây (15 phút) | 10 giây | Đặt sát thời gian chạy thật; việc dài hơn 15 phút không hợp với Lambda |
| Ephemeral storage | Dung lượng `/tmp`, 512 tới 10.240 MB | 512 MB | Xử lý file lớn (ảnh, video, file nén) |
| Environment variables | Cặp key/value, tổng tối đa 4 KB, mã hoá khi lưu bằng KMS | `DDB_TABLE`, `APP_VERSION` | Không đặt bí mật dạng rõ; đọc từ Secrets Manager hay Parameter Store (Bài 34) |
| Execution role | Role mà code dùng khi gọi AWS | `todo-lambda-api` | Mỗi function một role, quyền tối thiểu |
| Layers | Tối đa 5 layer; code và layer giải nén tổng tối đa 250 MB | `todo-core` | Thư viện dùng chung giữa nhiều function |
| Logging config | Định dạng `Text` hay `JSON`, mức log ứng dụng và hệ thống, log group | JSON, INFO, INFO | Môi trường có lượng log lớn: tăng mức log để giảm chi phí |
| Package type | Zip (tối đa 50 MB khi tải trực tiếp, 250 MB giải nén) hoặc container image (tối đa 10 GB) | Zip | Thư viện lớn (machine learning) |
| SnapStart | Chụp ảnh môi trường sau init, các cold start sau khôi phục từ ảnh đó (Java, Python, .NET) | Tắt | Cold start dài vì init nặng |
| VPC | Đặt function vào subnet để gọi tài nguyên private | Không | Bài 42 |
| Reserved / provisioned concurrency | Giới hạn hoặc giữ sẵn số môi trường | Không | Bài 42 |

Ngoài bảng trên còn có giới hạn cho dữ liệu vào ra: event của lần gọi đồng bộ và response tối đa 6 MB, event của lần gọi bất đồng bộ tối đa 1 MB. Muốn gửi file lớn, gửi đường dẫn tới S3 thay vì gửi nội dung.

#### 5. Todo API trên Lambda bằng Terraform

##### 5.1. Tách phần dùng chung thành layer

Todo API trên Lambda gồm hai phần: phần đọc ghi DynamoDB và kiểm tra dữ liệu (dùng lại ở worker của Bài 44), và phần nhận HTTP request rồi chọn việc cần làm. Phần đầu đặt trong layer `todo-core`, file `lambda/layer/python/todo_core.py`:

```python
"""Bài 41: phần dùng chung của todo API trên Lambda, đóng gói thành layer.

Function API (Bài 41–43) và worker (Bài 44) cùng import module này,
nên logic đọc ghi DynamoDB chỉ viết một lần.
"""
import os
import re
import time
import uuid

import boto3

TABLE = os.environ.get("DDB_TABLE", "todos")
DUE = re.compile(r"^\d{4}-\d{2}-\d{2}$")  # hạn chót dạng 2026-12-20

# Tạo client ngoài handler: chỉ chạy một lần lúc init của mỗi môi trường thực thi,
# các lần gọi sau (warm) dùng lại kết nối có sẵn.
ddb = boto3.client("dynamodb")


class BadRequest(Exception):
    pass


def new_todo_id():
    # Mili giây lúc tạo + 6 ký tự ngẫu nhiên: sort key tăng dần theo thời gian.
    return f"{int(time.time() * 1000):013d}-{uuid.uuid4().hex[:6]}"


def parse_new_todo(body):
    """Kiểm tra body của POST /api/todos, trả về (title, due)."""
    if not isinstance(body, dict) or not isinstance(body.get("title"), str):
        raise BadRequest('body phải là JSON {"title": "..."}')
    title, due = body["title"].strip(), body.get("due")
    if not title:
        raise BadRequest("title không được rỗng")
    if due is not None and not (isinstance(due, str) and DUE.match(due)):
        raise BadRequest("due phải có dạng YYYY-MM-DD")
    return title, due


def load_todos(owner):
    todos, kwargs = [], {}
    while True:  # mỗi lần Query trả tối đa 1 MB; còn nữa thì có LastEvaluatedKey
        r = ddb.query(TableName=TABLE,
                      KeyConditionExpression="#o = :o",
                      ExpressionAttributeNames={"#o": "owner"},
                      ExpressionAttributeValues={":o": {"S": owner}}, **kwargs)
        for it in r["Items"]:
            todo = {"id": it["todo_id"]["S"], "title": it["title"]["S"],
                    "created_at": int(it["created_at"]["N"])}
            if "due" in it:
                todo["due"] = it["due"]["S"]
            todos.append(todo)
        if "LastEvaluatedKey" not in r:
            return todos
        kwargs = {"ExclusiveStartKey": r["LastEvaluatedKey"]}


def add_todo(owner, title, due=None):
    created = int(time.time())
    item = {"owner": {"S": owner}, "todo_id": {"S": new_todo_id()},
            "title": {"S": title}, "created_at": {"N": str(created)}}
    if due:
        item["due"] = {"S": due}
    ddb.put_item(TableName=TABLE, Item=item,
                 ConditionExpression="attribute_not_exists(todo_id)")
    todo = {"id": item["todo_id"]["S"], "title": title, "created_at": created}
    if due:
        todo["due"] = due
    return todo
```

`ddb = boto3.client("dynamodb")` nằm ở cấp module nên chỉ chạy một lần trong giai đoạn init của mỗi môi trường. boto3 có sẵn trong runtime Python của Lambda nên không cần đóng gói. Tuy vậy, phiên bản boto3 có sẵn do AWS chọn và có thể đổi khi runtime cập nhật; ứng dụng production thường đóng gói phiên bản boto3 cố định của mình (trong layer hoặc cùng code) để không bất ngờ.

Với Python, code trong layer phải nằm trong thư mục `python/` của file zip. Lambda giải nén layer vào `/opt`, và `/opt/python` có sẵn trong `sys.path`, nên handler chỉ cần `import todo_core`.

##### 5.2. Handler

File `lambda/api/handler.py` nhận event dạng **payload 2.0**, định dạng mà Function URL và HTTP API của API Gateway (Bài 43) cùng dùng:

```python
"""Bài 41: todo API chạy trên Lambda.

Nhận event dạng payload 2.0 (Function URL ở Bài 41, HTTP API ở Bài 43),
trả về dict {statusCode, headers, body}.
"""
import base64
import hashlib
import json
import logging
import os
import time

import todo_core  # từ layer todo-core

APP_VERSION = os.environ.get("APP_VERSION", "dev")
logger = logging.getLogger()  # mức log do ApplicationLogLevel của function quyết định
OWNER = "public"  # Bài 43 thay bằng sub trong JWT do API Gateway kiểm

# Biến toàn cục: sống qua các lần gọi trên cùng một môi trường thực thi.
STARTED_AT = time.time()
invocations = 0


def respond(status, body):
    return {"statusCode": status,
            "headers": {"Content-Type": "application/json; charset=utf-8"},
            "body": json.dumps(body, ensure_ascii=False)}


def owner_of(event):
    # Khi đứng sau API Gateway có JWT authorizer (Bài 43), claims nằm trong requestContext.
    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    return claims.get("sub", OWNER)


def read_body(event):
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode()
    try:
        return json.loads(raw)
    except ValueError:
        raise todo_core.BadRequest('body phải là JSON {"title": "..."}')


def burn_cpu(rounds):
    """Việc tốn CPU để so thời gian chạy theo memory (Bài 41)."""
    h = b"todo"
    for _ in range(rounds):
        h = hashlib.sha256(h).digest()
    return h.hex()[:16]


def lambda_handler(event, context):
    global invocations
    invocations += 1
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    path = event.get("rawPath", "/")
    resp = route(method, path, event, context)
    # Với log format JSON, các trường trong extra thành trường riêng của dòng log
    logger.info("request", extra={"method": method, "path": path, "status": resp["statusCode"],
                                  "invocations_in_env": invocations})
    return resp


def route(method, path, event, context):
    try:
        if method == "GET" and path == "/api/info":
            return respond(200, {
                "version": APP_VERSION,
                "function": context.function_name,
                "function_version": context.function_version,
                "memory_mb": int(context.memory_limit_in_mb),
                "env_age_s": round(time.time() - STARTED_AT, 1),
                "invocations_in_env": invocations,
            })
        if method == "GET" and path == "/api/todos":
            return respond(200, todo_core.load_todos(owner_of(event)))
        if method == "POST" and path == "/api/todos":
            title, due = todo_core.parse_new_todo(read_body(event))
            return respond(201, todo_core.add_todo(owner_of(event), title, due))
        if method == "GET" and path == "/api/burn":
            rounds = int((event.get("queryStringParameters") or {}).get("rounds", "200000"))
            t0 = time.perf_counter()
            digest = burn_cpu(rounds)
            return respond(200, {"rounds": rounds, "ms": round((time.perf_counter() - t0) * 1000),
                                 "memory_mb": int(context.memory_limit_in_mb), "digest": digest})
        return respond(404, {"error": "not found"})
    except todo_core.BadRequest as e:
        return respond(400, {"error": str(e)})
```

Event có `requestContext.http.method` và `rawPath` để chọn route, `body` là chuỗi (có thể mã hoá base64), và handler trả về dict có `statusCode`, `headers`, `body`. Function URL chuyển dict đó thành HTTP response.

Biến toàn cục `STARTED_AT` và `invocations` dùng để quan sát vòng đời môi trường: `/api/info` trả về môi trường này đã sống bao lâu và đã xử lý bao nhiêu request. Route `/api/burn` tính SHA-256 lặp lại nhiều lần, một việc chỉ tốn CPU, dùng cho thí nghiệm memory ở mục 7.

##### 5.3. Terraform

Stack mới `infra/lambda`, file `main.tf`:

```hcl
data "aws_dynamodb_table" "todos" {
  name = var.ddb_table
}

# ---------- Layer: module todo_core dùng chung ----------
# Layer là file zip; với Python, code phải nằm trong thư mục python/ của zip
# để Lambda thêm vào sys.path (giải nén ra /opt/python).
data "archive_file" "layer" {
  type        = "zip"
  source_dir  = "${path.module}/../../lambda/layer"
  output_path = "${path.module}/build/todo-core.zip"
}

resource "aws_lambda_layer_version" "todo_core" {
  layer_name               = "todo-core"
  filename                 = data.archive_file.layer.output_path
  source_code_hash         = data.archive_file.layer.output_base64sha256
  compatible_runtimes      = ["python3.15"]
  compatible_architectures = ["arm64"]
  description              = "todo_core: đọc ghi DynamoDB, kiểm tra dữ liệu"
}

# ---------- Code của function ----------
data "archive_file" "api" {
  type        = "zip"
  source_dir  = "${path.module}/../../lambda/api"
  output_path = "${path.module}/build/api.zip"
}

# ---------- Execution role ----------
data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
    # Chỉ Lambda của chính tài khoản này được nhận role
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.me.account_id]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "todo-lambda-api"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

data "aws_iam_policy_document" "api" {
  # Ghi log vào đúng log group của function (log group do Terraform tạo bên dưới,
  # nên role không cần logs:CreateLogGroup)
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*"]
  }
  statement {
    sid       = "TodoTable"
    actions   = ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"]
    resources = [data.aws_dynamodb_table.todos.arn]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "todo-api"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

# ---------- Log group: tạo trước để đặt retention ----------
resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/todo-api"
  retention_in_days = 7
}

# ---------- Function ----------
resource "aws_lambda_function" "api" {
  function_name    = "todo-api"
  role             = aws_iam_role.api.arn
  runtime          = "python3.15"
  architectures    = ["arm64"]
  handler          = "handler.lambda_handler" # file handler.py, hàm lambda_handler
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256
  layers           = [aws_lambda_layer_version.todo_core.arn]

  memory_size = var.memory_size
  timeout     = var.timeout
  ephemeral_storage {
    size = 512 # MB trong /tmp, mặc định 512, tối đa 10240
  }

  environment {
    variables = {
      DDB_TABLE   = data.aws_dynamodb_table.todos.name
      APP_VERSION = var.app_version
    }
  }

  logging_config {
    log_format            = "JSON"
    log_group             = aws_cloudwatch_log_group.api.name
    application_log_level = "INFO"
    system_log_level      = "WARN"
  }

  depends_on = [aws_iam_role_policy.api]
}

# ---------- Function URL: endpoint HTTPS riêng của function ----------
resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "NONE" # Bài 43 đặt API Gateway với JWT authorizer phía trước
}
```

Vài điểm đáng chú ý:

- **`archive_file`** (provider `hashicorp/archive`) đóng gói thư mục thành zip ngay lúc plan. `source_code_hash` là hash của zip: code đổi thì hash đổi, Terraform mới cập nhật function. Không có trường này, sửa code mà Terraform không thấy thay đổi.
- **Log group tạo trước bằng Terraform** để đặt `retention_in_days = 7`. Nếu để Lambda tự tạo, log group giữ log mãi mãi, và role cần thêm quyền `logs:CreateLogGroup`. Policy của role chỉ cho ghi vào đúng log group này.
- **Role chỉ có quyền trên bảng `todos`**, và trust policy có điều kiện `aws:SourceAccount` để chỉ Lambda của chính tài khoản này nhận được role.
- **`aws_lambda_function_url`** với `authorization_type = "NONE"`: ai có URL cũng gọi được. Đủ cho lab; Bài 43 đặt API Gateway với xác thực JWT phía trước.

```text
$ terraform -chdir=infra/lambda apply
...
aws_cloudwatch_log_group.api: Creation complete after 0s 
aws_iam_role.api: Creation complete after 2s 
aws_iam_role_policy.api: Creation complete after 1s 
aws_lambda_layer_version.todo_core: Creation complete after 11s 
aws_lambda_function.api: Creation complete after 7s 
aws_lambda_function_url.api: Creation complete after 1s 
Apply complete! Resources: 6 added, 0 changed, 0 destroyed.
function_url = "https://<url-id>.lambda-url.ap-southeast-1.on.aws/"
```

Layer mất 11 giây vì Lambda phải nhận và xử lý zip. Kiểm tra layer vừa tạo và cấu trúc zip của nó:

```text
$ aws lambda list-layer-versions --layer-name todo-core --query "LayerVersions[].{Version:Version, Runtimes:CompatibleRuntimes[0], Arch:CompatibleArchitectures[0], Created:CreatedDate}" --output table
--------------------------------------------------------------------
|                         ListLayerVersions                        |
+-------+--------------------------------+-------------+-----------+
| Arch  |            Created             |  Runtimes   |  Version  |
+-------+--------------------------------+-------------+-----------+
|  arm64|  2026-12-14T11:09:34.703+0000  |  python3.15 |  1        |
+-------+--------------------------------+-------------+-----------+
$ unzip -l infra/lambda/build/todo-core.zip
Archive:  infra/lambda/build/todo-core.zip
  Length      Date    Time    Name
---------  ---------- -----   ----
     2645  01-01-2049 00:00   python/todo_core.py
---------                     -------
     2645                     1 file
```

Mỗi lần nội dung layer đổi, Terraform tạo một **version** mới (`todo-core:2`, `:3`...). Version là bất biến; function trỏ vào một version cụ thể nên đổi layer không ảnh hưởng function đang chạy cho tới khi function được cập nhật.

##### 5.4. Quyền gọi Function URL

Function URL với `authorization_type = "NONE"` vẫn cần resource-based policy cho phép người ngoài gọi. Tôi không khai báo `aws_lambda_permission` nào, nhưng sau khi apply, policy của function đã có sẵn hai statement:

```text
$ aws lambda get-policy --function-name todo-api --query Policy --output text | python3 -m json.tool
{
    "Version": "2012-10-17",
    "Id": "default",
    "Statement": [
        {
            "Sid": "FunctionURLAllowPublicAccess",
            "Effect": "Allow",
            "Principal": "*",
            "Action": "lambda:InvokeFunctionUrl",
            "Resource": "arn:aws:lambda:ap-southeast-1:111122223333:function:todo-api",
            "Condition": {
                "StringEquals": {
                    "lambda:FunctionUrlAuthType": "NONE"
                }
            }
        },
        {
            "Sid": "FunctionURLAllowInvokeAction",
            "Effect": "Allow",
            "Principal": "*",
            "Action": "lambda:InvokeFunction",
            "Resource": "arn:aws:lambda:ap-southeast-1:111122223333:function:todo-api",
            "Condition": {
                "Bool": {
                    "lambda:InvokedViaFunctionUrl": "true"
                }
            }
        }
    ]
}
```

Một request qua Function URL cần cả hai quyền: `lambda:InvokeFunctionUrl`, và `lambda:InvokeFunction` với điều kiện request đi qua Function URL. Điều kiện ở statement thứ hai quan trọng: nó cho phép gọi qua URL, nhưng không cho người ngoài gọi thẳng API `Invoke` của Lambda. Nếu bạn tự viết policy cho Function URL (ví dụ với `AWS_IAM`), nhớ cấp đủ cả hai.

##### 5.5. Gọi thử

```text
$ U=https://<url-id>.lambda-url.ap-southeast-1.on.aws
$ curl -s -X POST $U/api/todos -H "Content-Type: application/json" -d '{"title": "Học Lambda", "due": "2026-12-20"}'
{"id": "1797246603935-22e299", "title": "Học Lambda", "created_at": 1797246603, "due": "2026-12-20"}
$ curl -s -X POST $U/api/todos -d '{"title": "Viết handler"}'
{"id": "1797246604191-6ceb2e", "title": "Viết handler", "created_at": 1797246604}
$ curl -s $U/api/todos | jq -c ".[]"
{"id":"1797246603935-22e299","title":"Học Lambda","created_at":1797246603,"due":"2026-12-20"}
{"id":"1797246604191-6ceb2e","title":"Viết handler","created_at":1797246604}
$ curl -s -w " HTTP %{http_code}\n" -X POST $U/api/todos -d '{"title": "  "}'
{"error": "title không được rỗng"} HTTP 400
$ curl -s -w " HTTP %{http_code}\n" $U/khong-co
{"error": "not found"} HTTP 404
$ for i in 1 2 3 4 5; do curl -s $U/api/info | jq -c "{env_age_s, invocations_in_env}"; done
{"env_age_s":15.1,"invocations_in_env":7}
{"env_age_s":15.3,"invocations_in_env":8}
{"env_age_s":15.5,"invocations_in_env":9}
{"env_age_s":15.6,"invocations_in_env":10}
{"env_age_s":15.8,"invocations_in_env":11}
```

Todo ghi thẳng vào bảng DynamoDB của Bài 32. Các lỗi đầu vào trả 400, đường dẫn lạ trả 404, đúng như handler quy định.

Năm lần gọi `/api/info` cuối cho thấy cách Lambda dùng lại môi trường: `env_age_s` tăng dần, `invocations_in_env` tăng từ 7 tới 11. Cả năm request rơi vào cùng một môi trường, môi trường đó đã sống 15 giây và đã xử lý 6 request trước đó (POST, GET...). Biến toàn cục không mất giữa các lần gọi. Đây là lý do tạo client boto3 ở cấp module có lợi, và cũng là lý do không được dùng biến toàn cục để lưu dữ liệu riêng của một request: request sau có thể nhìn thấy.

#### 6. Log và cold start

##### 6.1. Log dạng JSON

Handler ghi một dòng log cho mỗi request bằng module `logging` chuẩn:

```python
logger.info("request", extra={"method": method, "path": path, "status": resp["statusCode"],
                              "invocations_in_env": invocations})
```

Với `log_format = "JSON"`, Lambda chuyển mỗi dòng log thành một object JSON, kèm `timestamp`, `level`, `requestId`, và các trường trong `extra` thành trường riêng. Log dạng này lọc được bằng CloudWatch Logs Insights theo từng trường (`filter status >= 500`) mà không phải viết regex. `application_log_level = "INFO"` nghĩa là bỏ các dòng `DEBUG`; đổi mức log không cần sửa code.

##### 6.2. Mức log hệ thống làm mất dòng report

Lần deploy đầu, tôi đặt `system_log_level = "WARN"` với ý định giảm lượng log. Đọc log sau ba request:

```text
{"timestamp": "2026-12-14T11:10:42Z", "level": "INFO", "message": "Found credentials in environment variables.", "logger": "botocore.credentials", "requestId": ""}
{"timestamp": "2026-12-14T11:10:42Z", "level": "INFO", "message": "request", "logger": "root", "requestId": "e5aca60e-3243-40f8-a828-b4191ca2a00d", "method": "GET", "path": "/api/info", "status": 200, "invocations_in_env": 1}
{"timestamp": "2026-12-14T11:10:42Z", "level": "INFO", "message": "request", "logger": "root", "requestId": "05ef9458-2ec0-4774-b8c8-09ae5f9efe08", "method": "GET", "path": "/api/info", "status": 200, "invocations_in_env": 2}
{"timestamp": "2026-12-14T11:10:42Z", "level": "INFO", "message": "request", "logger": "root", "requestId": "62b3ee39-e346-43b5-a791-fd96450d5131", "method": "GET", "path": "/api/info", "status": 200, "invocations_in_env": 3}
```

Chỉ còn log của ứng dụng. Các dòng của Lambda (`platform.start`, `platform.report`) đều ở mức `INFO` nên bị lọc mất, kéo theo mọi số đo: thời gian chạy, thời gian tính tiền, memory đã dùng, thời gian init. Không có chúng thì không thể biết function chậm vì đâu. Tôi đổi về `system_log_level = "INFO"` và apply lại. Log của ba request tiếp theo, lần đầu là cold start vì đổi cấu hình tạo môi trường mới:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-api --start-time $START --query "events[].message" --output text
{"time":"2026-12-14T11:11:12.689Z","type":"platform.initStart","record":{"initializationType":"on-demand","phase":"init","runtimeVersion":"python:3.15.mainline.v75","functionName":"todo-api","functionVersion":"$LATEST","instanceId":"2026/12/14/todo-api[$LATEST]98daaed88ccf494fab731bc891705172","instanceMaxMemory":268435456}}
{"timestamp": "2026-12-14T11:11:13Z", "level": "INFO", "message": "Found credentials in environment variables.", "logger": "botocore.credentials", "requestId": ""}
{"time":"2026-12-14T11:11:13.180Z","type":"platform.start","record":{"requestId":"31b50ee8-a087-4849-96b8-87c29f9bb6f8","functionArn":"arn:aws:lambda:ap-southeast-1:111122223333:function:todo-api","version":"$LATEST"}}
{"timestamp": "2026-12-14T11:11:13Z", "level": "INFO", "message": "request", "logger": "root", "requestId": "31b50ee8-a087-4849-96b8-87c29f9bb6f8", "method": "GET", "path": "/api/todos", "status": 200, "invocations_in_env": 1}
{"time":"2026-12-14T11:11:13.329Z","type":"platform.report","record":{"requestId":"31b50ee8-a087-4849-96b8-87c29f9bb6f8","metrics":{"durationMs":147.933,"billedDurationMs":635,"memorySizeMB":256,"maxMemoryUsedMB":95,"initDurationMs":486.613},"status":"success"}}
{"time":"2026-12-14T11:11:13.549Z","type":"platform.start","record":{"requestId":"4161ac96-e704-4bb9-963d-996c572ed9ae","functionArn":"arn:aws:lambda:ap-southeast-1:111122223333:function:todo-api","version":"$LATEST"}}
{"timestamp": "2026-12-14T11:11:13Z", "level": "INFO", "message": "request", "logger": "root", "requestId": "4161ac96-e704-4bb9-963d-996c572ed9ae", "method": "GET", "path": "/api/todos", "status": 200, "invocations_in_env": 2}
{"time":"2026-12-14T11:11:13.568Z","type":"platform.report","record":{"requestId":"4161ac96-e704-4bb9-963d-996c572ed9ae","metrics":{"durationMs":18.902,"billedDurationMs":19,"memorySizeMB":256,"maxMemoryUsedMB":95},"status":"success"}}
{"time":"2026-12-14T11:11:13.698Z","type":"platform.start","record":{"requestId":"6e48b745-9d97-48b9-84d6-3b2b96b8c6dc","functionArn":"arn:aws:lambda:ap-southeast-1:111122223333:function:todo-api","version":"$LATEST"}}
{"timestamp": "2026-12-14T11:11:13Z", "level": "INFO", "message": "request", "logger": "root", "requestId": "6e48b745-9d97-48b9-84d6-3b2b96b8c6dc", "method": "GET", "path": "/api/todos", "status": 200, "invocations_in_env": 3}
{"time":"2026-12-14T11:11:13.705Z","type":"platform.report","record":{"requestId":"6e48b745-9d97-48b9-84d6-3b2b96b8c6dc","metrics":{"durationMs":6.362,"billedDurationMs":7,"memorySizeMB":256,"maxMemoryUsedMB":95},"status":"success"}}
```

Đọc theo thứ tự:

1. **`platform.initStart`**: bắt đầu tạo môi trường. Có phiên bản runtime đang dùng (`python:3.15.mainline.v75`) và `initializationType: on-demand`.
2. **`platform.report` của request đầu**: `initDurationMs: 486.613`. Gần nửa giây cho init: khởi động Python, nạp layer, `import boto3` (thư viện lớn) và tạo client. `durationMs: 147.933` cho handler, lâu hơn các lần sau vì lần gọi DynamoDB đầu tiên phải mở kết nối TLS mới. `billedDurationMs: 635` là tổng của hai số trên.
3. **Request 2 và 3**: không còn `initDurationMs`, handler chỉ 18,9 ms rồi 6,4 ms vì kết nối tới DynamoDB đã có sẵn.

Request đầu của một môi trường mới mất khoảng 635 ms trong Lambda, các request sau chỉ vài chục mili giây. Với API, cold start xảy ra khi có môi trường mới: lần gọi đầu, sau khi deploy hay đổi cấu hình, khi tải tăng cần thêm môi trường, hoặc khi môi trường cũ bị dừng sau một thời gian không dùng. Cách giảm cold start:

- **Giảm việc trong init**: chỉ import thứ thật sự cần, tránh nạp dữ liệu lớn lúc khởi động.
- **Tăng memory**: init cũng được cấp CPU theo memory (mục 7).
- **SnapStart**: Lambda chạy init một lần lúc publish version, lưu ảnh của môi trường, các cold start sau khôi phục từ ảnh.
- **Provisioned concurrency**: giữ sẵn một số môi trường đã init (Bài 42), có tính phí kể cả khi không có request.

#### 7. Memory quyết định CPU

Lambda không cho chọn CPU. CPU được cấp tỉ lệ thuận với memory: function 1.769 MB có một vCPU đầy đủ, function 128 MB chỉ có khoảng 7% của một vCPU. Function ở mục 2 chỉ dùng 34 MB RAM, nhưng nếu nó tính toán nhiều, 128 MB sẽ rất chậm.

Để đo, tôi đổi memory bằng CLI rồi gọi `/api/burn` (300.000 lần SHA-256) ba lần ở mỗi mức, bỏ qua lần gọi đầu vì đó là cold start:

```text
$ U=https://<url-id>.lambda-url.ap-southeast-1.on.aws
$ for m in 128 256 512 1024 1769 3008; do
    aws lambda update-function-configuration --function-name todo-api --memory-size $m > /dev/null
    aws lambda wait function-updated-v2 --function-name todo-api
    curl -s "$U/api/burn?rounds=300000" > /dev/null      # bỏ lần cold start
    for i in 1 2 3; do curl -s "$U/api/burn?rounds=300000" | jq -c "{memory_mb, ms}"; done
  done
{"memory_mb":128,"ms":2407}
{"memory_mb":128,"ms":2544}
{"memory_mb":128,"ms":2536}
{"memory_mb":256,"ms":1535}
{"memory_mb":256,"ms":1621}
{"memory_mb":256,"ms":1601}
{"memory_mb":512,"ms":746}
{"memory_mb":512,"ms":810}
{"memory_mb":512,"ms":791}
{"memory_mb":1024,"ms":294}
{"memory_mb":1024,"ms":335}
{"memory_mb":1024,"ms":325}
{"memory_mb":1769,"ms":192}
{"memory_mb":1769,"ms":184}
{"memory_mb":1769,"ms":216}
{"memory_mb":3008,"ms":161}
{"memory_mb":3008,"ms":162}
{"memory_mb":3008,"ms":173}
```

Lấy trung bình và tính chi phí theo giá arm64 ở Singapore (0,0000133334 USD mỗi GB-giây, cộng 0,20 USD mỗi triệu request):

| Memory (MB) | Thời gian trung bình (ms) | GB-giây mỗi lần | Chi phí cho 1 triệu lần (USD) |
|---|---|---|---|
| 128 | 2496 | 0,312 | 4,36 |
| 256 | 1586 | 0,396 | 5,49 |
| 512 | 782 | 0,391 | 5,42 |
| 1024 | 318 | 0,318 | 4,44 |
| 1769 | 197 | 0,341 | 4,75 |
| 3008 | 165 | 0,486 | 6,68 |

Bảng này có hai kết luận đáng nhớ:

- **Từ 128 lên 1024 MB, function nhanh hơn gần 8 lần mà chi phí gần như không đổi.** Memory gấp 8 lần nhưng thời gian giảm 8 lần, nên GB-giây giữ nguyên. Với việc tốn CPU, chọn memory thấp nhất không tiết kiệm mà chỉ làm người dùng chờ lâu hơn.
- **Trên 1.769 MB, tốc độ gần như không tăng thêm.** Code Python này chạy một thread, chỉ dùng được một vCPU. Từ 1.769 lên 3.008 MB, function có thêm vCPU nhưng không dùng tới, thời gian chỉ giảm từ 197 xuống 165 ms còn chi phí tăng 40%. Memory trên 1.769 MB chỉ có ích khi code chạy song song (nhiều thread, nhiều process) hoặc thật sự cần nhiều RAM.

Với API todo, thời gian chủ yếu là chờ DynamoDB, không phải CPU, nên 256 MB là đủ. Cách chọn đúng là đo với tải thật, như bảng trên; công cụ mã nguồn mở AWS Lambda Power Tuning tự động hoá việc này bằng Step Functions. Lưu ý bảng dùng thời gian đo trong code, Lambda tính tiền theo `billedDurationMs` trong dòng report, lớn hơn một chút.

#### 8. Khi function chạy quá timeout

Đặt memory 128 MB và timeout 3 giây, rồi gọi một việc cần khoảng 5 giây ở mức memory đó:

```text
$ aws lambda update-function-configuration --function-name todo-api --memory-size 128 --timeout 3 \
    --query "{MemorySize:MemorySize, Timeout:Timeout, LastUpdateStatus:LastUpdateStatus}"
{
    "MemorySize": 128,
    "Timeout": 3,
    "LastUpdateStatus": "InProgress"
}
$ curl -s -w " HTTP %{http_code} sau %{time_total}s\n" "$U/api/burn?rounds=600000"
Internal Server Error HTTP 502 sau 3.698554s
```

Function URL trả `502 Internal Server Error` sau khoảng 3,7 giây. Log cho biết chuyện gì đã xảy ra:

```text
$ aws logs filter-log-events --log-group-name /aws/lambda/todo-api --start-time $START --query "events[].message" --output text
{"time":"2026-12-14T11:12:41.819Z","type":"platform.initStart","record":{"initializationType":"on-demand","phase":"init","runtimeVersion":"python:3.15.mainline.v75","functionName":"todo-api","functionVersion":"$LATEST","instanceId":"2026/12/14/todo-api[$LATEST]aa215d93a4514055a7561fcd79610af6","instanceMaxMemory":134217728}}
{"time":"2026-12-14T11:12:42.245Z","type":"platform.start","record":{"requestId":"7d6357cc-177a-4cbc-bcd3-beec9d63113d","functionArn":"arn:aws:lambda:ap-southeast-1:111122223333:function:todo-api","version":"$LATEST"}}
{"time":"2026-12-14T11:12:45.246Z","type":"platform.runtimeDone","record":{"requestId":"7d6357cc-177a-4cbc-bcd3-beec9d63113d","status":"timeout","metrics":{"durationMs":3000.648,"producedBytes":0}}}
{"time":"2026-12-14T11:12:45.373Z","type":"platform.report","record":{"requestId":"7d6357cc-177a-4cbc-bcd3-beec9d63113d","metrics":{"durationMs":3000.0,"billedDurationMs":3416,"memorySizeMB":128,"maxMemoryUsedMB":93,"initDurationMs":415.839},"status":"timeout"}}
```

- `platform.runtimeDone` có `"status":"timeout"` đúng 3.000 ms sau `platform.start`: Lambda dừng handler giữa chừng. Handler không có cơ hội ghi log hay dọn dẹp, nên không có dòng log `request` nào của ứng dụng.
- `billedDurationMs: 3416` gồm 3 giây timeout và 416 ms init. Request lỗi vẫn bị tính tiền.
- Sau timeout, Lambda khởi động lại môi trường đó. Kiểm chứng với cấu hình bình thường (256 MB, timeout 10 giây): trước một request bị timeout, môi trường đã sống 163 giây và xử lý 6 request; ngay sau đó, `/api/info` báo môi trường mới tinh:

```text
$ for i in 1 2; do curl -s $U/api/info | jq -c "{env_age_s, invocations_in_env}"; done
{"env_age_s":163.3,"invocations_in_env":5}
{"env_age_s":163.4,"invocations_in_env":6}
$ curl -s -o /dev/null -w "burn: HTTP %{http_code} sau %{time_total}s\n" "$U/api/burn?rounds=2500000"
burn: HTTP 502 sau 10.126352s
$ for i in 1 2; do curl -s $U/api/info | jq -c "{env_age_s, invocations_in_env}"; done
{"env_age_s":0.0,"invocations_in_env":1}
{"env_age_s":0.2,"invocations_in_env":2}
```

  Mọi thứ ở cấp module (client, kết nối, cache) mất theo, và request kế tiếp phải chạy lại init.

Hai việc cần làm với timeout: đặt nó sát thời gian chạy thật (timeout quá dài làm một lỗi treo tốn tiền tới 15 phút), và nếu handler có việc có thể kéo dài, kiểm tra `context.get_remaining_time_in_millis()` để dừng sớm và trả lỗi rõ ràng thay vì bị cắt ngang.

Memory và timeout vừa đổi bằng CLI, bên ngoài Terraform. Plan tiếp theo phát hiện ngay sự khác biệt và đưa về đúng giá trị trong mã nguồn:

```text
$ terraform -chdir=infra/lambda plan
...
  # aws_lambda_function.api will be updated in-place
      ~ memory_size                    = 128 -> 256
      ~ timeout                        = 3 -> 10
Plan: 0 to add, 1 to change, 0 to destroy.
```

Đổi cấu hình bằng CLI hay console tiện để thử, nhưng sau đó luôn apply lại để Terraform và tài khoản khớp nhau.

#### 9. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** `lab/lambda-41/check-41.sh` kiểm tra cấu hình function, layer, Function URL, việc ghi đọc DynamoDB, kiểm tra đầu vào và cấu hình log:

```text
$ bash lab/lambda-41/check-41.sh https://<url-id>.lambda-url.ap-southeast-1.on.aws/
PASS  1. todo-api: python3.15, arm64, Active
PASS  2. có layer todo-core
PASS  3. Function URL trả /api/info
PASS  4. POST rồi GET thấy todo vừa tạo trong DynamoDB
PASS  5. title rỗng bị từ chối với 400
PASS  6. log group giữ 7 ngày, log dạng JSON
Kết quả: 6 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Thêm một route `GET /api/todos/<id>` dùng `GetItem` vào layer và handler, deploy, xem version mới của layer. Rồi chạy thí nghiệm memory với `/api/todos` thay vì `/api/burn`: tăng memory có còn làm request nhanh hơn không?

**Mức 3, trả lời không cần console.** Vì sao tạo `boto3.client` trong handler làm function chậm hơn? Function dùng 40 MB RAM và tính toán nhiều trong 2 giây ở 128 MB: nên tăng memory không? Vì sao request ngay sau một lần timeout lại cold start?

#### 10. Dọn tài nguyên

Bài 42 dùng tiếp function `todo-api`, layer và bảng DynamoDB, nên chỉ xoá những gì của phần thử (đã làm ở mục 2 và 3). Function không chạy thì không tốn tiền; log group giữ log 7 ngày. Nếu dừng series ở đây:

```bash
terraform -chdir=infra/lambda destroy
terraform -chdir=infra/dynamodb destroy
```

Layer version cũ không bị xoá khi Terraform tạo version mới (Terraform chỉ quản lý version hiện tại). Kiểm tra bằng `aws lambda list-layer-versions --layer-name todo-core` và xoá version thừa bằng `aws lambda delete-layer-version`.

#### Tóm tắt

- Lambda chạy hàm của bạn khi có sự kiện, trong các môi trường thực thi mỗi môi trường xử lý một request một lúc. Lần gọi cần môi trường mới chạy init (cold start); các lần sau dùng lại môi trường (warm start), giữ nguyên biến toàn cục, kết nối và `/tmp`.
- Tiền tính theo số request và GB-giây, gồm cả thời gian init. arm64 rẻ hơn x86_64 khoảng 20%.
- Tham số chính: runtime, architecture, handler, memory (128 tới 10.240 MB), timeout (tối đa 900 giây), ephemeral storage (tới 10 GB), biến môi trường (tối đa 4 KB), execution role, layer (tối đa 5), cấu hình log.
- Memory quyết định CPU. Với việc tốn CPU, tăng memory có thể nhanh hơn nhiều lần mà chi phí không đổi; trên 1.769 MB chỉ có lợi nếu code chạy song song.
- Đặt việc tốn kém (client, kết nối) ngoài handler. Tạo log group bằng Terraform để có retention; đừng đặt `system_log_level` cao hơn `INFO` nếu cần dòng report.
- Timeout cắt ngang handler, vẫn tính tiền, và làm môi trường khởi động lại.
- Function URL cho một endpoint HTTPS không cần API Gateway; với `NONE`, policy cần cả `lambda:InvokeFunctionUrl` và `lambda:InvokeFunction`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Chạy code khi có sự kiện, không quản lý server, trả tiền theo lần chạy | Lambda |
| Việc chạy lâu hơn 15 phút | Không dùng Lambda: ECS, Batch, EC2 hoặc Step Functions chia nhỏ việc |
| Function chạy chậm vì thiếu CPU | Tăng memory (CPU tỉ lệ với memory) |
| Function cần file tạm lớn | Tăng ephemeral storage `/tmp` (tới 10 GB), hoặc gắn EFS |
| Thư viện dùng chung giữa nhiều function | Lambda layer |
| Thư viện vượt 250 MB | Đóng gói function bằng container image (tới 10 GB) |
| Function cần gọi DynamoDB, S3 | Execution role với quyền tối thiểu, không dùng access key |
| Cấu hình khác nhau giữa môi trường, không sửa code | Biến môi trường; bí mật thì đọc từ Secrets Manager hoặc Parameter Store |
| Giảm cold start | Provisioned concurrency, SnapStart, giảm việc trong init |
| Endpoint HTTPS đơn giản cho một function | Function URL; cần throttling, xác thực, nhiều route thì API Gateway |
| Giảm chi phí Lambda | Chuyển sang arm64, chọn memory theo số đo, Compute Savings Plans |

#### Câu hỏi ôn tập

**1.** Một function Python xử lý ảnh mất 8 giây với 512 MB memory và chỉ dùng 200 MB RAM. Đội muốn giảm thời gian xử lý mà không tăng nhiều chi phí. Nên làm gì trước?

<details markdown="1">
<summary>Đáp án</summary>

Tăng memory, ví dụ lên 1.769 MB. CPU của Lambda tỉ lệ với memory, nên việc tốn CPU sẽ nhanh hơn gần tương ứng; vì thời gian giảm cùng tỉ lệ memory tăng, GB-giây và chi phí gần như không đổi. RAM thừa không phải lý do để giữ memory thấp. Nếu code chỉ dùng một thread, tăng quá 1.769 MB sẽ ít tác dụng.

</details>

**2.** Một function cần một thư viện machine learning nặng 1,5 GB. Triển khai bằng file zip bị lỗi vượt giới hạn. Cách nào phù hợp?

<details markdown="1">
<summary>Đáp án</summary>

Đóng gói function bằng **container image** (tối đa 10 GB) và đẩy lên ECR. Zip và layer cộng lại chỉ được 250 MB khi giải nén. Gắn EFS cũng là một cách để nạp thư viện lớn, nhưng làm init chậm hơn và cần function nằm trong VPC.

</details>

**3.** Một function tạo kết nối tới database bên trong handler. Khi tải tăng, database báo quá nhiều kết nối, và mỗi request mất thêm 100 ms. Sửa thế nào?

<details markdown="1">
<summary>Đáp án</summary>

Tạo kết nối ở cấp module (ngoài handler) để mỗi môi trường thực thi chỉ mở một kết nối và dùng lại qua các lần warm start. Với database quan hệ, đặt **RDS Proxy** (Bài 29) giữa Lambda và database để gom kết nối, vì số môi trường Lambda có thể tăng rất nhanh.

</details>

**4.** Một function có timeout 15 phút. Thỉnh thoảng một API bên ngoài bị treo và function chạy đủ 15 phút rồi mới lỗi, làm hoá đơn tăng. Nên làm gì?

<details markdown="1">
<summary>Đáp án</summary>

Đặt timeout của function sát thời gian chạy bình thường, và đặt timeout cho chính lời gọi API bên ngoài (ví dụ 5 giây). Lambda tính tiền cả thời gian chạy của lần gọi bị timeout. Kiểm tra `context.get_remaining_time_in_millis()` để dừng trước khi hết giờ.

</details>

**5.** Đội cần lưu mật khẩu database cho một function. Một kỹ sư đề xuất đặt mật khẩu vào biến môi trường vì biến môi trường đã được mã hoá bằng KMS. Cách nào tốt hơn?

<details markdown="1">
<summary>Đáp án</summary>

Lưu mật khẩu trong **Secrets Manager** (có rotation) hoặc Parameter Store kiểu `SecureString`, cấp quyền đọc cho execution role, đọc lúc init và cache lại. Biến môi trường được mã hoá khi lưu nhưng ai có quyền xem cấu hình function đều đọc được giá trị rõ, và đổi mật khẩu phải cập nhật function.

</details>

Bài tiếp theo đi sâu vào cách function được gọi: đồng bộ và bất đồng bộ, retry và destination, event source mapping, concurrency và giới hạn 10 của tài khoản lab, version và alias để deploy an toàn, và đặt Lambda vào VPC.
