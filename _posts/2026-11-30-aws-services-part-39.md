---
layout: post
title:  "356. AWS cho backend developer (Bài 39: ECS phần 1: cluster, task definition và task Fargate đầu tiên)."
date:   2026-11-30 14:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ECS, Fargate, Container, IAM, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 39
---
Bài 38 đã đưa image của todo API lên ECR. Giờ cần một nơi chạy image đó. Bạn có thể tạo máy EC2, cài Docker và `docker run`, nhưng như vậy lại quay về những việc của Bài 12 tới 19: chọn AMI, vá hệ điều hành, viết user data, tự khởi động lại container khi nó chết, tự phân bổ container lên nhiều máy. **Amazon ECS** (Elastic Container Service) làm những việc đó: bạn mô tả container cần gì, ECS tìm chỗ chạy, theo dõi và thay khi hỏng. Với **Fargate**, bạn thậm chí không có máy EC2 nào để quản lý.

Bài này là phần 1 của ECS: các khái niệm, task definition với từng tham số, hai IAM role mà người mới hay nhầm, chạy một task Fargate ARM64, đọc log, vào trong container bằng ECS Exec, và đọc lỗi khi task không khởi động được. Bài 40 chạy todo API thành một **service** sau ALB, deploy không downtime và auto scaling.

> **Trong bài này**
> - **Bạn sẽ làm được:** phân biệt cluster, task definition, task, service; chọn giữa Fargate, EC2 và Managed Instances; viết task definition bằng console và Terraform, hiểu từng tham số; tách task execution role và task role; chạy task Fargate ARM64 bằng `run-task` và gọi API trong đó; đọc log ở CloudWatch Logs; vào container bằng ECS Exec; đọc `stoppedReason` khi task hỏng.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** Fargate ARM ở Singapore tính 0,04045 USD mỗi vCPU mỗi giờ và 0,00442 USD mỗi GB bộ nhớ mỗi giờ, theo giây, tối thiểu 1 phút. Task 0,25 vCPU, 0,5 GB tốn khoảng 0,012 USD mỗi giờ, cộng 0,005 USD mỗi giờ cho IP public. Bảng DynamoDB on-demand và log gần như 0. Cả lab dưới 0,1 USD.
> - **Cần có:** repository `todo-api` với image `v6.8` của Bài 38; `infra/network`; bảng DynamoDB `todos` (`infra/dynamodb`) và cấu hình `/todo/prod` trong Parameter Store (`infra/config`) của Bài 32 và 34. Để dùng ECS Exec cần cài Session Manager plugin cho AWS CLI (Bài 13).
> - **Đề thi SAA-C03:** thuộc D2 (kiến trúc) và D3 (hiệu năng). Đề hay hỏi: Fargate hay EC2 launch type, task role hay instance role, ECS hay EKS, chạy container không quản lý server.

> **Thuật ngữ trong bài**
> - **Cluster**: nhóm logic chứa các task và service, cùng cấu hình chung (nơi lấy năng lực tính toán, monitoring). Một cluster có thể trống, không tốn tiền.
> - **Task definition**: bản mô tả (JSON) của một hoặc nhiều container chạy cùng nhau: image, CPU, bộ nhớ, port, biến môi trường, log, IAM role. Mỗi lần sửa tạo một **revision** mới (`todo-api:1`, `todo-api:2`...).
> - **Task**: một lần chạy thật của task definition, gồm các container trong đó. Giống quan hệ giữa class và object.
> - **Service**: giữ cho N task của một task definition luôn chạy, thay task hỏng, gắn task vào load balancer (Bài 40).
> - **Launch type / capacity provider**: nơi task chạy: Fargate (AWS lo máy), EC2 (máy của bạn trong cluster), Managed Instances (máy EC2 do ECS quản lý).
> - **ECS agent**: phần mềm của ECS chạy cạnh container, nhận lệnh từ ECS, kéo image, khởi động container, báo trạng thái. Với Fargate, agent nằm trong hạ tầng của AWS.

#### 1. ECS gồm những gì

![Các thành phần của ECS trong lab](/assets/images/post_356/ecs-parts.svg)

Bạn viết **task definition**, đăng ký với ECS. Khi gọi `run-task` (hoặc khi service cần thêm task), ECS tạo một **task** trong **cluster**: với Fargate, AWS cấp một môi trường tính toán riêng cho task (một micro-VM, không chia kernel với task của người khác), gắn một network interface vào subnet bạn chọn, rồi kéo image và khởi động container. Ở mỗi bước ECS cần quyền gọi dịch vụ AWS khác, và có hai role riêng cho hai loại việc:

- **Task execution role**: ECS agent dùng để chuẩn bị task: kéo image từ ECR, ghi log vào CloudWatch Logs, đọc secret để đưa vào biến môi trường. Code của bạn không dùng role này.
- **Task role**: code trong container dùng khi gọi AWS, ở đây là boto3 đọc Parameter Store và ghi DynamoDB. Nó thay cho instance profile của máy EC2 ở Bài 13 và Bài 32.

Nhầm hai role này là lỗi hay gặp nhất khi mới dùng ECS: cấp quyền DynamoDB cho execution role thì app vẫn bị AccessDenied, cấp quyền ECR cho task role thì task vẫn không kéo được image.

##### 1.1. Fargate, EC2 hay Managed Instances

| | Fargate | EC2 (tự quản lý) | Managed Instances |
|---|---|---|---|
| Ai lo máy | AWS, bạn không thấy máy nào | Bạn: chọn AMI, vá, scale Auto Scaling group | ECS tạo, vá và thay máy EC2 cho bạn |
| Tính tiền | vCPU và GB mỗi giây của task | Giờ chạy của máy EC2, dù task dùng ít hay nhiều | Máy EC2 cộng phí quản lý |
| Chọn loại máy | Không; chỉ chọn CPU, bộ nhớ, kiến trúc | Mọi loại EC2, kể cả GPU | Theo yêu cầu (GPU, loại CPU, mạng) |
| SSH vào máy | Không có máy để SSH; dùng ECS Exec | Có | Không |
| Hợp với | Đa số API, worker, cron job | Cần GPU, cần tận dụng Reserved/Spot instance đã có, lượng tải ổn định rất lớn | Cần phần cứng đặc biệt nhưng không muốn tự vá máy |

Todo API là một API nhỏ, lưu lượng thay đổi theo giờ: Fargate là lựa chọn tự nhiên. Fargate còn có **Fargate Spot**: chạy trên năng lực dư của AWS, rẻ hơn tới khoảng 70%, có thể bị lấy lại với thông báo trước 2 phút, hợp cho worker xử lý hàng đợi hay job có thể chạy lại (Bài 40 dùng trong capacity provider strategy).

#### 2. Tạo cluster trên console

Mở **Amazon ECS → Clusters → Create cluster**. Phần quan trọng là cách lấy năng lực tính toán và monitoring:

![Tạo cluster: infrastructure và monitoring](/assets/images/post_356/console-01-cluster.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Cluster name | Tên cluster, dùng trong mọi lệnh | `todo` | Một cluster cho mỗi môi trường (`todo-staging`, `todo-prod`) |
| Infrastructure | **Fargate only**, **Fargate and Managed Instances**, hoặc **Fargate and Self-managed instances** (EC2 trong Auto Scaling group của bạn) | Fargate only | Xem bảng ở mục 1.1 |
| Container Insights | Metric chi tiết của task và container (CPU, bộ nhớ, mạng từng task), tính tiền theo metric và log | Turned off | Production: bật, thường chọn bản enhanced observability để xem đến từng container |
| Encryption | KMS key mã hoá ephemeral storage của task Fargate và managed storage | Mặc định (khoá của AWS) | Yêu cầu tự quản lý khoá (Bài 35) |
| Service Connect defaults | Namespace Cloud Map để các service gọi nhau bằng tên | Không dùng | Nhiều service nội bộ gọi nhau (Bài 40 nhắc lại) |

Cluster chỉ là nhóm logic, tạo bằng Terraform ở mục 4.

#### 3. Task definition trên console

Mở **Task definitions → Create new task definition**. Form dài, chia làm ba phần.

**Phần 1: hạ tầng.** Chọn nơi chạy:

![Task definition: family và launch type](/assets/images/post_356/console-02-launch-type.jpg)

Rồi kiến trúc, network mode và kích thước task:

![Task definition: kiến trúc và kích thước task](/assets/images/post_356/console-03-task-size.jpg)

**Phần 2: container.** Một task definition có tới 10 container. Todo API chỉ cần một:

![Task definition: container](/assets/images/post_356/console-04-container.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Task definition family | Tên chung của các revision | `todo-api` | |
| Launch type | Task definition dùng được với loại hạ tầng nào. ECS kiểm tra các tham số có hợp lệ với loại đó không | AWS Fargate | |
| Operating system/Architecture | Hệ điều hành và kiến trúc CPU, phải khớp với image | Linux/ARM64 | Image chỉ có amd64: Linux/X86_64. Windows container: các bản Windows Server |
| Network mode | Cách task nối mạng. Fargate chỉ có `awsvpc`: mỗi task một network interface (ENI), một IP riêng trong subnet, security group riêng | awsvpc | Với EC2 launch type còn có `bridge` (container dùng mạng của Docker trên máy, nhiều task chung IP của máy) và `host` |
| Task size: CPU, Memory | Tài nguyên dành cho cả task. Fargate chỉ nhận các cặp nhất định: 0,25 vCPU đi với 0,5, 1 hoặc 2 GB; 1 vCPU từ 2 tới 8 GB... | 0,25 vCPU, 0,5 GB | Theo đo đạc: xem CPU, bộ nhớ thật của task trên CloudWatch rồi chỉnh. Thiếu bộ nhớ thì container bị kill (`OutOfMemoryError`) |
| Task role | Role cho code trong container | `todo-ecs-task` | Mỗi app một role với đúng quyền cần |
| Task execution role | Role cho ECS agent | `todo-ecs-execution` | Thêm quyền đọc secret nếu dùng `secrets` (mục 4.2) |
| Container name | Tên container trong task | `api` | Bài 40 dùng tên này khi gắn vào target group |
| Essential container | Container này dừng thì cả task dừng | Yes | Sidecar phụ (gom log, proxy) có thể đặt No |
| Image URI | Image cần chạy | `<registry>/todo-api:v6.8` | Production nên dùng tag cụ thể hoặc digest, không dùng `latest` (Bài 38) |
| Port mappings | Port container lắng nghe; với awsvpc, port trên ENI của task trùng port container | 8000 | Đặt tên port (`http`) để Service Connect và ALB tham chiếu |
| Read only root file system | Container không ghi được vào filesystem, trừ volume gắn vào | Bật | Tắt khi cần ECS Exec (mục 6) hoặc app phải ghi file tạm (tốt hơn: gắn volume cho thư mục đó) |
| Environment variables | Biến môi trường dạng chữ thường, hoặc lấy từ Secrets Manager, Parameter Store | `CONFIG_PATH`, `AWS_REGION` | Giá trị bí mật: dùng `secrets` thay vì `environment` |
| Log collection | Gửi stdout và stderr của container tới CloudWatch Logs (log driver `awslogs`) | Bật | Gửi tới nơi khác (OpenSearch, Datadog...): FireLens |
| HealthCheck | Lệnh chạy trong container để báo container còn khoẻ | Gọi `/api/info` bằng Python | Container hỏng mà process chưa chết: ECS thấy UNHEALTHY và service thay task |
| Restart policy | Khởi động lại container trong cùng task thay vì thay cả task | Tắt | Container hay chết vì lỗi tạm thời, muốn hồi phục nhanh mà không đổi IP |

**Phần 3: storage.** Task Fargate có 20 GiB ephemeral storage miễn phí (tăng được tới 200 GiB, tính thêm tiền), mất khi task dừng. Dữ liệu cần giữ thì dùng EFS (Bài 14) hoặc dịch vụ lưu trữ như S3, DynamoDB.

Tôi không bấm **Create**: task definition được viết bằng Terraform để nằm trong code.

#### 4. Terraform

##### 4.1. Cluster và task definition

Stack mới `infra/ecs`. File `main.tf`:

```hcl
# Bài 39: cluster, task definition và security group cho todo API trên Fargate.
resource "aws_ecs_cluster" "todo" {
  name = "todo"

  # Container Insights tính tiền theo metric; lab dùng metric mặc định của ECS.
  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

# Log của container (stdout, stderr) đi vào đây qua log driver awslogs
resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/todo-api"
  retention_in_days = 7
}

resource "aws_ecs_task_definition" "api" {
  family                   = "todo-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256 # 0,25 vCPU
  memory                   = 512 # MiB
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64" # image chỉ có manifest linux/arm64 (Bài 38)
  }

  container_definitions = jsonencode([
    {
      name      = "api"
      image     = "${data.aws_ecr_repository.todo_api.repository_url}:${var.image_tag}"
      essential = true

      portMappings = [{ containerPort = 8000, protocol = "tcp", name = "http", appProtocol = "http" }]

      environment = [
        { name = "CONFIG_PATH", value = var.config_path },
        { name = "AWS_REGION", value = var.region },
      ]

      # App không ghi file nào khi dùng DynamoDB: khoá filesystem lại.
      # ECS Exec cần ghi file trong container, nên khi debug phải mở khoá (mục 6).
      readonlyRootFilesystem = !var.debug_exec

      # Có tiến trình init (PID 1) dọn tiến trình con mồ côi, nên bật khi dùng ECS Exec
      linuxParameters = { initProcessEnabled = var.debug_exec }

      healthCheck = {
        command     = ["CMD-SHELL", "python -c \"import urllib.request; urllib.request.urlopen('http://localhost:8000/api/info', timeout=2)\" || exit 1"]
        interval    = 30
        timeout     = 5
        retries     = 3
        startPeriod = 10
      }

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.api.name
          awslogs-region        = var.region
          awslogs-stream-prefix = "api"
        }
      }

      stopTimeout = 10
    }
  ])
}

# Bài 39 chạy task trong public subnet, có IP public, chỉ IP của bạn gọi được port 8000.
# Bài 40 đổi sang private subnet sau ALB.
resource "aws_security_group" "task" {
  name        = "todo-ecs-task"
  description = "todo API task tren Fargate"
  vpc_id      = data.aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "from_me" {
  security_group_id = aws_security_group.task.id
  cidr_ipv4         = var.my_ip_cidr
  from_port         = 8000
  to_port           = 8000
  ip_protocol       = "tcp"
  description       = "Bai 39: goi thang task tu may ca nhan"
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.task.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
  description       = "Keo image tu ECR, goi DynamoDB, Parameter Store, CloudWatch Logs"
}
```

Vài chỗ cần giải thích:

- `cpu = 256`, `memory = 512`: đơn vị CPU là 1/1024 vCPU, bộ nhớ là MiB. 256 CPU unit là 0,25 vCPU.
- `runtime_platform.cpu_architecture = "ARM64"`: bỏ trống thì mặc định là X86_64, và task sẽ không kéo được image chỉ có manifest ARM64 (mục 7).
- `readonlyRootFilesystem = !var.debug_exec` và `linuxParameters`: mặc định khoá filesystem; biến `debug_exec` dùng ở mục 6.
- `healthCheck.command` chạy **trong** container, nên chỉ dùng được công cụ có trong image. Image `python:3.14-slim` không có `curl`, nên lệnh kiểm tra viết bằng Python. `startPeriod` là thời gian chờ cho app khởi động trước khi lần kiểm tra lỗi bắt đầu được tính.
- `stopTimeout = 10`: khi task dừng, ECS gửi SIGTERM rồi đợi 10 giây (mặc định 30) trước khi SIGKILL. App nên bắt SIGTERM để xử lý xong request dở.
- Security group chỉ cho IP của tôi gọi port 8000. Biến `my_ip_cidr` đặt trong `terraform.tfvars`.

##### 4.2. Hai IAM role

File `iam.tf`:

```hcl
data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
    # Chỉ task của chính account này được dùng role (chống confused deputy)
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.me.account_id]
    }
  }
}

# 1. Task execution role: ECS agent dùng để CHUẨN BỊ chạy task
#    (kéo image từ ECR, ghi log vào CloudWatch Logs). Code của app không dùng role này.
resource "aws_iam_role" "execution" {
  name               = "todo-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# 2. Task role: code trong container dùng (boto3 tự lấy credentials của role này).
#    Cùng quyền với role của máy EC2 ở Bài 32 và 34: một bảng DynamoDB, một đường dẫn cấu hình.
resource "aws_iam_role" "task" {
  name               = "todo-ecs-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

locals {
  ddb_table_arn = "arn:aws:dynamodb:${var.region}:${data.aws_caller_identity.me.account_id}:table/${var.ddb_table}"
  param_arn     = "arn:aws:ssm:${var.region}:${data.aws_caller_identity.me.account_id}:parameter${var.config_path}"
}

data "aws_iam_policy_document" "task" {
  statement {
    sid       = "TodoTable"
    actions   = ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"]
    resources = [local.ddb_table_arn, "${local.ddb_table_arn}/index/*"]
  }
  statement {
    sid       = "TodoConfig"
    actions   = ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:GetParameters"]
    resources = [local.param_arn, "${local.param_arn}/*"]
  }
  # ECS Exec (mục 6): mở phiên Session Manager vào container
  statement {
    sid = "EcsExec"
    actions = [
      "ssmmessages:CreateControlChannel", "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel", "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "todo-app"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}
```

Execution role dùng managed policy `AmazonECSTaskExecutionRolePolicy`, gồm quyền kéo image từ mọi repository ECR và ghi log. Nếu task definition có `secrets` (lấy biến môi trường từ Secrets Manager hay Parameter Store), execution role cần thêm `secretsmanager:GetSecretValue` hoặc `ssm:GetParameters` trên đúng secret đó: ECS agent đọc secret **trước khi** container chạy rồi đưa vào biến môi trường. Todo API thì tự đọc cấu hình bằng boto3 lúc chạy (Bài 34), nên quyền Parameter Store nằm ở task role.

Điều kiện `aws:SourceAccount` trong trust policy đảm bảo chỉ task của account này được nhận role, phòng trường hợp dịch vụ ECS bị lừa dùng role thay cho account khác (confused deputy).

##### 4.3. Apply

```text
$ terraform -chdir=infra/ecs apply
...
aws_cloudwatch_log_group.api: Creation complete after 1s [id=/ecs/todo-api]
aws_security_group.task: Creation complete after 2s [id=sg-0a4dd7f7bb7c1ee86]
aws_iam_role.task: Creation complete after 2s [id=todo-ecs-task]
aws_iam_role.execution: Creation complete after 2s [id=todo-ecs-execution]
aws_vpc_security_group_ingress_rule.from_me: Creation complete after 1s [id=sgr-0b5b7493b566340b5]
aws_vpc_security_group_egress_rule.all: Creation complete after 1s [id=sgr-0e9501faee40cbb5f]
aws_ecs_task_definition.api: Creation complete after 1s [id=todo-api]
aws_iam_role_policy_attachment.execution: Creation complete after 1s [id=todo-ecs-execution/arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy]
aws_iam_role_policy.task: Creation complete after 1s [id=todo-ecs-task:todo-app]
aws_ecs_cluster.todo: Creation complete after 11s [id=arn:aws:ecs:ap-southeast-1:111122223333:cluster/todo]
Apply complete! Resources: 10 added, 0 changed, 0 destroyed.
```

Task definition được đăng ký với revision 1. Cluster trống chưa chạy gì nên chưa tốn tiền.

#### 5. Chạy task đầu tiên

##### 5.1. run-task

`run-task` chạy một task không có service quản lý: hợp cho job chạy một lần (migrate database, xử lý một lô dữ liệu). Task chạy trong public subnet với IP public để gọi thẳng từ máy tôi, không cần load balancer hay NAT Gateway:

```text
$ aws ecs run-task --cluster todo --task-definition todo-api --launch-type FARGATE --enable-execute-command \
    --network-configuration "awsvpcConfiguration={subnets=[subnet-09f1a44ab8d51536c],securityGroups=[sg-0a4dd7f7bb7c1ee86],assignPublicIp=ENABLED}" \
    --query "tasks[0].{taskArn:taskArn, lastStatus:lastStatus, desiredStatus:desiredStatus, cpu:cpu, memory:memory, platformVersion:platformVersion, az:availabilityZone}"
{
    "taskArn": "arn:aws:ecs:ap-southeast-1:111122223333:task/todo/a43f124466af43c59a411706ac682fa1",
    "lastStatus": "PROVISIONING",
    "desiredStatus": "RUNNING",
    "cpu": "256",
    "memory": "512",
    "platformVersion": "1.4.0",
    "az": "ap-southeast-1a"
}
```

`platformVersion: 1.4.0` là phiên bản nền tảng Fargate cho Linux (`LATEST`). Task đi qua các trạng thái:

```text
# Theo dõi trạng thái task mỗi 5 giây
$ while true; do aws ecs describe-tasks --cluster todo --tasks $TASK --query "tasks[0].[lastStatus, healthStatus]" --output text; sleep 5; done
14:03:57  PROVISIONING	UNKNOWN
14:04:02  PENDING	UNKNOWN
14:04:08  RUNNING	UNKNOWN
14:05:00  RUNNING	HEALTHY
```

- **PROVISIONING**: Fargate cấp tài nguyên, gắn ENI vào subnet.
- **PENDING**: kéo image, chuẩn bị container.
- **RUNNING**: container đã chạy. `healthStatus` vẫn `UNKNOWN` cho tới khi health check có kết quả.
- **HEALTHY** sau khoảng 50 giây: lần kiểm tra đầu tiên sau `startPeriod` 10 giây, rồi các lần cách nhau 30 giây.

Từ lúc gọi `run-task` tới RUNNING mất khoảng 15 giây, kéo image 67 MB mất 5 giây. Máy EC2 với user data ở Bài 16 thường cần hơn một phút mới phục vụ được request, vì phải boot hệ điều hành và cài app.

##### 5.2. Gọi API trong task

```text
$ aws ecs describe-tasks --cluster todo --tasks $TASK --query "tasks[0].{started:startedAt, pull:[pullStartedAt,pullStoppedAt], eni:attachments[0].details[?name==\`networkInterfaceId\`].value|[0], privateIp:attachments[0].details[?name==\`privateIPv4Address\`].value|[0], image:containers[0].image, digest:containers[0].imageDigest}"
{
    "started": "2026-12-14T14:04:07.814000+07:00",
    "pull": [
        "2026-12-14T14:04:02.712000+07:00",
        "2026-12-14T14:04:07.965000+07:00"
    ],
    "eni": "eni-05283b259b5a86ad7",
    "privateIp": "10.0.0.168",
    "image": "111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6.8",
    "digest": "sha256:7e9eadb92c5cc5461eafe60a41864c3fa688fe77a0541fd58ea4576d56287c18"
}
$ aws ec2 describe-network-interfaces --network-interface-ids $ENI --query "NetworkInterfaces[0].{type:InterfaceType, publicIp:Association.PublicIp, sg:Groups[0].GroupName, desc:Description}"
{
    "type": "interface",
    "publicIp": "54.179.x.x",
    "sg": "todo-ecs-task",
    "desc": "arn:aws:ecs:ap-southeast-1:111122223333:attachment/0501dd35-9231-4d6d-9f58-b0303b3baa89"
}
$ curl -s http://$TASK_IP:8000/api/info
{"version": "v6.8", "host": "ip-10-0-0-168.ap-southeast-1.compute.internal", "attachments": false, "storage": "dynamodb", "auth": "off", "config": {"source": "parameter-store /todo/prod", "loaded_at": "07:05:10", "notice": "Chào mừng tới todo API"}}
$ curl -s -X POST -d '{"title":"chạy trên Fargate"}' http://$TASK_IP:8000/api/todos
{"id": "1797231911455-e10c53", "title": "chạy trên Fargate", "created_at": 1797231911}
$ curl -s http://$TASK_IP:8000/api/todos
[{"id": "1797231911455-e10c53", "title": "chạy trên Fargate", "created_at": 1797231911}]
```

- ENI có `Description` là ARN của một attachment của ECS: ENI này do ECS tạo và sẽ xoá khi task dừng. Mỗi task một ENI nghĩa là mỗi task một IP private trong subnet; subnet nhỏ có thể hết IP khi chạy nhiều task.
- `digest` là digest của image index `v6.8` lúc kéo. ECS ghi lại digest này, nên kể cả khi tag bị trỏ đi chỗ khác (với repository mutable), bạn vẫn biết task đang chạy đúng image nào.
- `/api/info` cho thấy app đọc cấu hình từ Parameter Store (`notice` là giá trị trong `/todo/prod/notice`) và lưu vào DynamoDB, bằng quyền của task role. `host` là hostname nội bộ của task.

##### 5.3. Log

Không có máy để SSH vào xem log. Mọi thứ container in ra stdout và stderr đi vào log group `/ecs/todo-api`, mỗi task một log stream `api/api/<task id>` (tiền tố, tên container, id task):

```text
$ aws logs tail /ecs/todo-api --since 10m --format short
2026-12-14T07:04:10 todo API v6.8 listening on 0.0.0.0:8000, storage: dynamodb todos, attachments bucket: -, config: parameter-store /todo/prod, auth: off
2026-12-14T07:04:39 127.0.0.1 "GET /api/info HTTP/1.1" 200 -
2026-12-14T07:05:09 127.0.0.1 "GET /api/info HTTP/1.1" 200 -
2026-12-14T07:05:11 14.191.x.x "GET /api/info HTTP/1.1" 200 -
2026-12-14T07:05:11 14.191.x.x "POST /api/todos HTTP/1.1" 201 -
2026-12-14T07:05:11 14.191.x.x "GET /api/todos HTTP/1.1" 200 -
```

Các request `GET /api/info` từ `127.0.0.1` mỗi 30 giây là health check của container. Ba request từ IP của tôi là ba lệnh `curl` ở trên.

#### 6. Vào trong container: ECS Exec

##### 6.1. Lần đầu: thất bại

Task được chạy với `--enable-execute-command`, task role có quyền `ssmmessages`, máy tôi có Session Manager plugin. Vậy mà:

```text
$ aws ecs execute-command --cluster todo --task $TASK --container api --interactive --command "sh"
aws: [ERROR]: An error occurred (InvalidParameterException) when calling the ExecuteCommand operation: The execute command failed because execute command was not enabled when the task was run or the execute command agent isn't running. Wait and try again or run a new task with execute command enabled and try again.
$ aws ecs describe-tasks --cluster todo --tasks $TASK --query "tasks[0].{enableExecuteCommand:enableExecuteCommand, agents:containers[0].managedAgents}"
{
    "enableExecuteCommand": true,
    "agents": [
        {
            "name": "ExecuteCommandAgent",
            "lastStatus": "STOPPED"
        }
    ]
}
```

`ExecuteCommandAgent` ở trạng thái `STOPPED`. ECS Exec hoạt động bằng cách đưa SSM agent vào container (giống Session Manager của Bài 13), và tài liệu của ECS ghi rõ agent này cần ghi file trong container: ECS Exec **không hỗ trợ** `readonlyRootFilesystem`. Đây là đánh đổi thật giữa bảo mật và khả năng debug. Lab giải quyết bằng biến `debug_exec`: chỉ khi debug mới mở khoá filesystem, đồng thời bật `initProcessEnabled` theo khuyến nghị của ECS Exec.

##### 6.2. Revision mới, task mới

Đặt `debug_exec = true` và apply. Task definition không sửa được, nên Terraform đăng ký revision 2 và hủy đăng ký revision 1 (`must be replaced`, `1 added, 1 destroyed`). Task đang chạy không tự đổi revision: phải dừng task cũ và chạy task mới.

```text
$ aws ecs stop-task --cluster todo --task $TASK --reason "Bai 39: chuyen sang revision 2" --query "task.[lastStatus, desiredStatus, stoppedReason]" --output text
RUNNING	STOPPED	Bai 39: chuyen sang revision 2
$ aws ecs run-task --cluster todo --task-definition todo-api:2 --enable-execute-command ...
```

Revision 1 chuyển sang `INACTIVE`: không chạy task mới từ nó được nữa, nhưng task đang chạy không bị ảnh hưởng. Khi task mới HEALTHY:

```text
$ aws ecs execute-command --cluster todo --task $TASK --container api --interactive \
    --command "sh -c 'id; ps -o pid,user,args; ls -ld /app /data; env | grep -E \"^(CONFIG_PATH|APP_VERSION|AWS_REGION|AWS_CONTAINER_CREDENTIALS_RELATIVE_URI)\" | sed \"s/=\(.\{12\}\).*/=\1.../\"'"
^D
Starting session with SessionId: ecs-execute-command-coe6v8p2zhdskvl9at65eilopa
uid=0(root) gid=0(root) groups=0(root)
sh: 1: ps: not found
drwxr-xr-x. 1 root root 4096 Dec 14 06:53 /app
drwxr-xr-x. 2 app  root 4096 Dec 14 06:53 /data
AWS_CONTAINER_CREDENTIALS_RELATIVE_URI=/v2/credenti...
AWS_REGION=ap-southeast...
CONFIG_PATH=/todo/prod
APP_VERSION=v6.8
Exiting session with sessionId: ecs-execute-command-coe6v8p2zhdskvl9at65eilopa.
```

```text
$ aws ecs execute-command --cluster todo --task $TASK --container api --interactive --command 'python -c "import boto3; print(boto3.client(\"sts\").get_caller_identity()[\"Arn\"]); [print(p.split(\"/\")[2], open(p).read().replace(chr(0),\" \").strip()) for p in __import__(\"glob\").glob(\"/proc/[0-9]*/cmdline\") if open(p).read()]"'
Starting session with SessionId: ecs-execute-command-t5ashp5n26ycjq6pvn2yct6ef4
arn:aws:sts::111122223333:assumed-role/todo-ecs-task/62131ff27d83432a8bc3d4d6ceb6cb4c
1 /dev/init -- python app.py
7 python app.py
9 /managed-agents/execute-command/amazon-ssm-agent
28 /managed-agents/execute-command/ssm-agent-worker
76 /managed-agents/execute-command/ssm-session-worker ecs-execute-command-t5ashp5n26ycjq6pvn2yct6ef4
86 python -c import boto3; print(boto3.client("sts").get_caller_identity()["Arn"]); [print(p.split("/")[2], open(p).read().replace(chr(0)," ").strip()) for p in __import__("glob").glob("/proc/[0-9]*/cmdline") if open(p).read()]
Exiting session with sessionId: ecs-execute-command-t5ashp5n26ycjq6pvn2yct6ef4.
```

Đọc kết quả:

- Lệnh trong ECS Exec chạy bằng **root**, dù Dockerfile đặt `USER app`. Đây là lý do nên giới hạn ai có quyền `ecs:ExecuteCommand`.
- Biến `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` là cách boto3 tìm credentials của task role: SDK gọi tới endpoint nội bộ `169.254.170.2` với đường dẫn này. Gọi STS từ trong container trả về `assumed-role/todo-ecs-task/<task id>`: đúng task role, tên phiên là id của task.
- PID 1 là `/dev/init` (do `initProcessEnabled`), app là PID 7, các tiến trình `/managed-agents/execute-command/...` là SSM agent mà ECS đưa vào. Image slim không có `ps`, nên tôi đọc `/proc` bằng Python.

Mỗi lần ECS Exec được ghi trong CloudTrail (Bài 37), kèm lệnh đã chạy:

```text
$ aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=ExecuteCommand --max-results 1 \
    --query "Events[0].CloudTrailEvent" --output text | jq "{eventTime, user: .userIdentity.arn, task: .requestParameters.task, container: .requestParameters.container, command: .requestParameters.command[0:60], session: .responseElements.session.sessionId}"
{
  "eventTime": "2026-12-14T07:07:50Z",
  "user": "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_EXAMPLE/<user>",
  "task": "62131ff27d83432a8bc3d4d6ceb6cb4c",
  "container": "api",
  "command": "python -c \"import boto3; print(boto3.client(\\\"sts\\\").get_cal",
  "session": "ecs-execute-command-t5ashp5n26ycjq6pvn2yct6ef4"
}
```

Có thể ghi cả nội dung phiên (lệnh và output) vào CloudWatch Logs hoặc S3 bằng `executeCommandConfiguration` của cluster. Debug xong, đặt lại `debug_exec = false`, apply (revision 3) và dừng task debug.

#### 7. Khi task không khởi động được

Thử đăng ký một task definition giống hệt nhưng đổi kiến trúc thành X86_64, trong khi image chỉ có manifest ARM64:

```text
# Cùng task definition, chỉ đổi cpuArchitecture thành X86_64 (image chỉ có linux/arm64)
$ aws ecs register-task-definition --cli-input-json file://td-x86.json --query "taskDefinition.[family, revision, runtimePlatform.cpuArchitecture]" --output text
todo-api-x86	1	X86_64
$ aws ecs run-task --cluster todo --task-definition todo-api-x86 --launch-type FARGATE --network-configuration "..."
$ aws ecs describe-tasks --cluster todo --tasks $TASK \
    --query "tasks[0].{lastStatus:lastStatus, stopCode:stopCode, stoppedReason:stoppedReason, container:containers[0].{exitCode:exitCode, reason:reason}}"
{
    "lastStatus": "STOPPED",
    "stopCode": "TaskFailedToStart",
    "stoppedReason": "CannotPullContainerError: pull image manifest has been retried 7 time(s): image Manifest does not contain descriptor matching platform 'linux/amd64'",
    "container": {
        "exitCode": null,
        "reason": null
    }
}
```

Task không bao giờ tới RUNNING, và không có dòng log nào trong CloudWatch vì container chưa từng chạy. Thông tin duy nhất nằm ở `stopCode` và `stoppedReason` của task: image index không có manifest cho `linux/amd64`. ECS thử kéo 7 lần rồi bỏ cuộc. Các `stoppedReason` hay gặp và nghĩa của chúng:

| stoppedReason chứa | Thường do |
|---|---|
| `CannotPullContainerError` ... `not found` hoặc `does not contain descriptor matching platform` | Sai tag, sai kiến trúc, hoặc repository ở region khác |
| `CannotPullContainerError` ... `i/o timeout` | Task không ra được ECR: private subnet không có NAT hay VPC endpoint (Bài 40), hoặc security group chặn chiều ra |
| `ResourceInitializationError: unable to pull secrets or registry auth` | Execution role thiếu quyền, hoặc không tới được Secrets Manager, Parameter Store |
| `Essential container in task exited` | App chết ngay khi khởi động; xem log của container và `exitCode` |
| `OutOfMemoryError: Container killed due to memory usage` | Bộ nhớ của task quá nhỏ |
| `Task failed container health checks` | Health check không qua (thường gặp khi chạy trong service) |

Task đã dừng chỉ xem được trong khoảng một giờ, nên khi một service liên tục thay task, nhớ đọc `stoppedReason` sớm. Dọn task definition thử nghiệm: `deregister-task-definition` rồi `delete-task-definitions`.

#### 8. Kiểm tra

**Mức 1: chạy script.** `check-39.sh` kiểm tra cluster, task definition, hai role, rồi chạy thật một task từ revision mới nhất, đợi HEALTHY, gọi API và tìm log của nó, cuối cùng dừng task:

```text
$ bash check-39.sh
PASS  1. cluster todo ACTIVE
PASS  2. task definition: ARM64, 256 CPU, 512 MiB, root filesystem read-only
PASS  3. execution role và task role là hai role riêng
PASS  4. task mới chạy và container health check HEALTHY
PASS  5. API trong task đọc cấu hình từ Parameter Store, lưu vào DynamoDB (task role hoạt động)
PASS  6. log của task nằm trong /ecs/todo-api, stream api/api/<task id>
Kết quả: 6 PASS, 0 FAIL
```

**Mức 2: tự kiểm bằng tay.**

- Mở cluster `todo` trên console, tab **Tasks**, lọc **Stopped** và đọc lý do dừng của từng task trong bài.
- So sánh JSON của revision 2 và revision 3 (`aws ecs describe-task-definition --task-definition todo-api:2` và `:3`).
- Gỡ quyền `TodoTable` khỏi task role, chạy lại task và xem app báo lỗi gì khi `POST /api/todos`.

**Mức 3: tự làm thêm.**

- Chạy task với capacity provider `FARGATE_SPOT` thay vì `--launch-type FARGATE` (`--capacity-provider-strategy capacityProvider=FARGATE_SPOT,weight=1`).
- Thêm một container thứ hai vào task definition (ví dụ một sidecar in log), đặt `essential = false`, và xem hai container chia chung `localhost` trong task.
- Ghi nội dung phiên ECS Exec vào CloudWatch Logs bằng `executeCommandConfiguration` của cluster.

#### 9. Dọn tài nguyên

Task chạy bằng `run-task` đã được dừng sau mỗi phần; kiểm tra không còn task nào:

```bash
aws ecs list-tasks --cluster todo --desired-status RUNNING   # phải rỗng
```

Cluster, task definition, role, log group không tốn tiền khi không có task chạy, nên giữ lại cho Bài 40. Dừng series ở đây thì:

```bash
terraform -chdir=infra/ecs destroy
terraform -chdir=infra/config destroy
terraform -chdir=infra/dynamodb destroy
```

#### Tóm tắt

- ECS chạy container theo mô tả của bạn. Task definition là bản thiết kế có revision; task là một lần chạy; service giữ số task luôn đủ; cluster là nhóm logic.
- Fargate không có máy để quản lý, tính tiền theo vCPU và GB mỗi giây; EC2 launch type cho bạn chọn loại máy nhưng phải tự vận hành; Managed Instances ở giữa.
- Execution role cho ECS agent (kéo image, ghi log, đọc secret trước khi chạy); task role cho code trong container. Đừng nhầm hai role.
- Với `awsvpc`, mỗi task có ENI, IP và security group riêng.
- Kiến trúc trong task definition phải khớp image; ARM64 rẻ hơn khoảng 20%.
- Log của container đi qua log driver `awslogs` vào CloudWatch Logs. Khi task không chạy được, đọc `stoppedReason`.
- ECS Exec mở phiên vào container qua SSM, chạy bằng root, được ghi trong CloudTrail, và không dùng được với root filesystem read-only.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Chạy container không muốn quản lý server | ECS (hoặc EKS) trên Fargate |
| Đã dùng Kubernetes, cần giữ công cụ Kubernetes | EKS |
| Cần GPU, hoặc muốn dùng Reserved Instance có sẵn cho container | ECS EC2 launch type (hoặc Managed Instances) |
| Container cần quyền đọc S3, DynamoDB | IAM **task role**, không dùng instance role hay access key |
| Task không kéo được image từ ECR, không ghi được log | Kiểm tra **task execution role** |
| Đưa mật khẩu database vào container an toàn | `secrets` trong task definition lấy từ Secrets Manager hoặc Parameter Store (execution role cần quyền đọc) |
| Mỗi task cần security group riêng | Network mode `awsvpc` |
| Job xử lý theo lô, chịu được gián đoạn, cần rẻ | Fargate Spot |
| Chạy một job container theo lịch | EventBridge Scheduler gọi `RunTask` (Bài 45) |
| Dữ liệu dùng chung giữa nhiều task, còn lại sau khi task dừng | EFS gắn vào task |

#### Câu hỏi ôn tập

**1.** Task ECS ghi được log, kéo được image, nhưng app báo `AccessDeniedException` khi gọi DynamoDB. Execution role đã có `dynamodb:PutItem`. Vì sao?

<details markdown="1">
<summary>Đáp án</summary>

Code trong container dùng **task role**, không dùng execution role. Execution role chỉ được ECS agent dùng để kéo image, ghi log và đọc secret. Chuyển quyền DynamoDB sang task role (và bỏ khỏi execution role) rồi chạy task mới.

</details>

**2.** Một công ty muốn chạy container mà không vá hệ điều hành, không quản lý cụm máy, và chỉ trả tiền cho tài nguyên container thật sự dùng. Chọn gì?

<details markdown="1">
<summary>Đáp án</summary>

ECS trên AWS Fargate (hoặc EKS trên Fargate nếu đã dùng Kubernetes). Fargate tính tiền theo vCPU và bộ nhớ của task mỗi giây, không có máy EC2 để vá hay scale.

</details>

**3.** Task Fargate dừng ngay với `CannotPullContainerError: ... i/o timeout`. Task chạy trong private subnet không có NAT Gateway. Có những cách sửa nào?

<details markdown="1">
<summary>Đáp án</summary>

Task cần đường tới ECR và S3 (nơi chứa layer). Hai cách: thêm NAT Gateway cho private subnet, hoặc tạo VPC endpoint `ecr.api`, `ecr.dkr` (interface) và S3 (gateway), cộng endpoint `logs` để ghi log. Chạy trong public subnet với IP public cũng được nhưng không nên cho production.

</details>

**4.** Vì sao app cần lưu dữ liệu ở đâu đó bên ngoài thay vì ghi file trong container Fargate?

<details markdown="1">
<summary>Đáp án</summary>

Ephemeral storage của task Fargate mất khi task dừng, và mỗi task có storage riêng nên các task không thấy dữ liệu của nhau. Dữ liệu cần giữ và dùng chung phải nằm ở DynamoDB, RDS, S3 hoặc EFS gắn vào task.

</details>

**5.** Đội vận hành muốn vào container đang chạy trên Fargate để xem file cấu hình, nhưng không mở port SSH. Làm thế nào, và cần chú ý gì?

<details markdown="1">
<summary>Đáp án</summary>

Dùng ECS Exec: chạy task với `enableExecuteCommand`, task role có quyền `ssmmessages:*` cần thiết, người dùng có quyền `ecs:ExecuteCommand`, máy người dùng có Session Manager plugin. Chú ý: lệnh chạy bằng root, mỗi phiên được ghi trong CloudTrail (nên ghi cả nội dung phiên vào CloudWatch Logs hoặc S3), và không dùng được khi root filesystem read-only.

</details>

Bài tiếp theo biến task này thành một service chạy trong private subnet sau ALB, với VPC endpoint cho ECR và CloudWatch Logs, deploy phiên bản mới không downtime, tự rollback khi deploy lỗi, và auto scaling theo CPU.
