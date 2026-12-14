---
layout: post
title:  "357. AWS cho backend developer (Bài 40: ECS phần 2: service trên Fargate sau ALB, deploy không downtime, auto scaling)."
date:   2026-11-30 14:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ECS, Fargate, ALB, Auto Scaling, VPC Endpoint, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 40
---
Ở Bài 39, task todo API chạy bằng `run-task`: một task, trong public subnet, có IP public, và nếu container chết thì không ai khởi động lại. Production cần nhiều hơn thế: nhiều task ở nhiều AZ, task hỏng được thay tự động, một địa chỉ HTTPS cố định phía trước, deploy phiên bản mới mà người dùng không gặp lỗi, tự quay lại bản cũ khi bản mới hỏng, và tự thêm task khi tải tăng.

Đó chính là những gì Auto Scaling group và ALB đã làm cho máy EC2 ở Bài 16 tới 19. Với container, ECS **service** đảm nhận vai trò đó. Bài này chạy todo API thành một service trong private subnet, không có NAT Gateway, sau ALB với HTTPS; deploy một bản mới không downtime; cố tình deploy một bản hỏng để xem circuit breaker tự rollback; tạo tải để auto scaling thêm task; rồi so ECS với App Runner, Elastic Beanstalk và EKS.

> **Trong bài này**
> - **Bạn sẽ làm được:** cho task trong private subnet kéo image và ghi log qua VPC endpoint thay vì NAT Gateway; tạo ECS service sau ALB (target group kiểu `ip`) bằng Terraform; hiểu rolling update qua `minimumHealthyPercent` và `maximumPercent`; deploy không downtime và kiểm chứng bằng request liên tục; để circuit breaker tự rollback một deploy hỏng; dùng Fargate Spot trong capacity provider strategy; cấu hình target tracking auto scaling và quan sát nó scale out, scale in; chọn giữa ECS, App Runner, Elastic Beanstalk và EKS.
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** 4 interface endpoint ở 2 AZ: 8 × 0,013 = 0,104 USD mỗi giờ. ALB khoảng 0,03 USD mỗi giờ. 2 tới 4 task Fargate ARM 0,25 vCPU: 0,025 tới 0,05 USD mỗi giờ (rẻ hơn với Fargate Spot). Lab vài giờ khoảng 0,5 USD. **Xoá ngay sau lab**: để cả tháng, riêng endpoint đã khoảng 75 USD.
> - **Cần có:** stack `infra/ecs` của Bài 39 (cluster, task definition, role), image trên ECR (Bài 38), bảng DynamoDB và cấu hình `/todo/prod`, hosted zone trên Route 53 (Bài 20) và cách cấp chứng chỉ ACM (Bài 22).
> - **Đề thi SAA-C03:** thuộc D2 (kiến trúc bền vững) và D3 (hiệu năng), D4 (chi phí). Đề hay hỏi: ECS service sau ALB, dynamic port mapping, auto scaling của ECS, deploy blue/green, task trong private subnet kéo image, chọn giữa ECS, EKS, App Runner, Beanstalk, Lambda.

> **Thuật ngữ trong bài**
> - **Service**: giữ `desiredCount` task của một task definition luôn chạy, thay task hỏng, đăng ký task vào target group, điều khiển việc deploy.
> - **Deployment**: một lần service chuyển từ revision này sang revision khác. Trong lúc deploy, service có hai deployment: `PRIMARY` (mới) và `ACTIVE` (cũ).
> - **Rolling update**: thay task cũ bằng task mới dần dần, trong giới hạn `minimumHealthyPercent` và `maximumPercent`.
> - **Deployment circuit breaker**: dừng một deployment khi task mới liên tục không lên được, và (nếu bật rollback) quay về deployment thành công gần nhất.
> - **Capacity provider strategy**: cách chia task của service lên các capacity provider (Fargate, Fargate Spot, Auto Scaling group của EC2) bằng `base` và `weight`.
> - **Service Auto Scaling**: Application Auto Scaling thay đổi `desiredCount` của service theo metric.

#### 1. Kiến trúc

![Todo API trên ECS Fargate sau ALB](/assets/images/post_357/ecs-service.svg)

ALB nằm ở hai public subnet, nhận HTTPS trên `ecs.example.com`. Task nằm ở hai private subnet, không có IP public; security group của task chỉ nhận port 8000 từ security group của ALB. Target group kiểu `ip`: với `awsvpc`, mỗi task có IP riêng, và ECS tự đăng ký IP của task mới, rút IP của task cũ khỏi target group.

#### 2. Task trong private subnet cần đường ra AWS

Task trong private subnet vẫn phải gọi nhiều dịch vụ AWS: kéo image từ ECR, ghi log vào CloudWatch Logs, đọc Parameter Store, ghi DynamoDB. VPC của series không bật NAT Gateway (biến `enable_nat_gateway` của Bài 9 để `false` cho đỡ tốn). Hai lựa chọn:

| | NAT Gateway | VPC endpoint |
|---|---|---|
| Cách hoạt động | Task ra Internet qua NAT, gọi endpoint công khai của AWS | Mỗi dịch vụ một endpoint trong VPC; DNS của dịch vụ trỏ về IP private (interface) hoặc route table trỏ tới (gateway) |
| Giá ở Singapore | 0,059 USD mỗi giờ mỗi NAT, cộng 0,059 USD mỗi GB đi qua | Interface: 0,013 USD mỗi giờ mỗi AZ, cộng 0,01 USD mỗi GB. Gateway (S3, DynamoDB): miễn phí |
| Ra Internet | Được (gọi API bên thứ ba, tải gói phần mềm) | Không, chỉ tới đúng dịch vụ có endpoint |
| Bảo mật | Mọi đích trên Internet | Chỉ các dịch vụ đã chọn; gắn được endpoint policy |

Với todo API, cần bốn interface endpoint (`ecr.api`, `ecr.dkr`, `logs`, `ssm`) và hai gateway endpoint (`s3`, `dynamodb`, có từ Bài 9 và 32). Layer của image ECR thực chất được tải từ S3, nên thiếu gateway endpoint S3 là task treo ở bước kéo image.

Một điều đáng nói thẳng: với lưu lượng nhỏ, 4 interface endpoint ở 2 AZ (0,104 USD mỗi giờ) **đắt hơn** một NAT Gateway (0,059 USD mỗi giờ). Endpoint có lợi khi lượng dữ liệu lớn (0,01 so với 0,059 USD mỗi GB; kéo image nhiều lần mỗi ngày cộng lại không nhỏ), khi yêu cầu bảo mật không cho task ra Internet, hoặc khi đã cần NAT ở mỗi AZ để không phụ thuộc một AZ. Lab chọn endpoint để thấy rõ task cần những dịch vụ nào.

Trong `infra/network`, thêm biến `enable_ecs_endpoints` vào danh sách interface endpoint có sẵn từ Bài 9:

```hcl
    # Bài 40: task Fargate trong subnet private kéo image (ecr.api, ecr.dkr; layer qua gateway S3),
    # ghi log (logs) và đọc Parameter Store (ssm) mà không cần NAT Gateway
    var.enable_ecs_endpoints ? ["ecr.api", "ecr.dkr", "logs", "ssm"] : [],
```

```text
$ terraform -chdir=infra/network apply     # enable_ecs_endpoints = true
...
aws_security_group.endpoints[0]: Creation complete after 2s 
aws_vpc_security_group_ingress_rule.endpoints_https[0]: Creation complete after 0s 
aws_vpc_endpoint.ssm["ecr.api"]: Creation complete after 32s 
aws_vpc_endpoint.ssm["ssm"]: Creation complete after 42s 
aws_vpc_endpoint.ssm["logs"]: Creation complete after 42s 
aws_vpc_endpoint.ssm["ecr.dkr"]: Creation complete after 42s 
Apply complete! Resources: 6 added, 0 changed, 0 destroyed.
```

```text
$ aws ec2 describe-vpc-endpoints --filters Name=vpc-id,Values=$VPC --output table \
    --query "VpcEndpoints[].{Service:ServiceName, Type:VpcEndpointType, State:State, Subnets:length(SubnetIds), PrivateDns:PrivateDnsEnabled}"
----------------------------------------------------------------------------------------------
|                                    DescribeVpcEndpoints                                    |
+------------+-----------------------------------------+------------+----------+-------------+
| PrivateDns |                 Service                 |   State    | Subnets  |    Type     |
+------------+-----------------------------------------+------------+----------+-------------+
|  False     |  com.amazonaws.ap-southeast-1.s3        |  available |  0       |  Gateway    |
|  False     |  com.amazonaws.ap-southeast-1.dynamodb  |  available |  0       |  Gateway    |
|  True      |  com.amazonaws.ap-southeast-1.ecr.api   |  available |  2       |  Interface  |
|  True      |  com.amazonaws.ap-southeast-1.ssm       |  available |  2       |  Interface  |
|  True      |  com.amazonaws.ap-southeast-1.logs      |  available |  2       |  Interface  |
|  True      |  com.amazonaws.ap-southeast-1.ecr.dkr   |  available |  2       |  Interface  |
+------------+-----------------------------------------+------------+----------+-------------+
```

Interface endpoint có một ENI ở mỗi private subnet và `PrivateDns = True`: trong VPC, tên `api.ecr.ap-southeast-1.amazonaws.com` phân giải ra IP private của endpoint, nên ECS agent và boto3 không cần cấu hình gì thêm.

#### 3. ALB, target group kiểu `ip` và chứng chỉ

Phần ALB giống Bài 16 và 22, chỉ khác ba điểm. File `infra/ecs/alb.tf`:

```hcl
resource "aws_security_group" "alb" {
  name        = "todo-ecs-alb"
  description = "ALB cua todo API tren ECS"
  vpc_id      = data.aws_vpc.main.id
}
resource "aws_vpc_security_group_egress_rule" "alb_to_tasks" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.service.id
  from_port                    = 8000
  to_port                      = 8000
  ip_protocol                  = "tcp"
}
# Task của service chỉ nhận traffic từ ALB
resource "aws_security_group" "service" {
  name        = "todo-ecs-service"
  description = "Task cua service todo-api"
  vpc_id      = data.aws_vpc.main.id
}
resource "aws_vpc_security_group_ingress_rule" "service_from_alb" {
  security_group_id            = aws_security_group.service.id
  referenced_security_group_id = aws_security_group.alb.id
  from_port                    = 8000
  to_port                      = 8000
  ip_protocol                  = "tcp"
}
resource "aws_vpc_security_group_egress_rule" "service_https" {
  security_group_id = aws_security_group.service.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
  description       = "VPC endpoints (ECR, Logs, SSM) va gateway endpoint S3, DynamoDB"
}
resource "aws_lb_target_group" "api" {
  name        = "todo-ecs-api"
  port        = 8000
  protocol    = "HTTP"
  vpc_id      = data.aws_vpc.main.id
  target_type = "ip" # Fargate (awsvpc): target là IP của từng task, không phải instance

  health_check {
    path                = "/api/info"
    interval            = 10
    healthy_threshold   = 2
    unhealthy_threshold = 3
    timeout             = 5
  }

  # Khi task bị rút ra, ALB đợi request đang xử lý xong tối đa 30 giây (mặc định 300)
  deregistration_delay = 30
}
resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09"
  certificate_arn   = aws_acm_certificate_validation.api.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
```

Phần chứng chỉ ACM cho `ecs.example.com`, bản ghi validate và bản ghi alias trỏ về ALB giống hệt Bài 22 nên không lặp lại ở đây.

Ba điểm khác so với ALB đứng trước Auto Scaling group:

- **`target_type = "ip"`**. Với network mode `awsvpc`, mỗi task có ENI và IP riêng, không gắn với một instance cụ thể (Fargate thậm chí không có instance để chọn). Target group phải là kiểu `ip`. Kiểu `instance` chỉ dùng với ECS trên EC2 ở network mode `bridge`, nơi nhiều container dùng chung IP của máy và khác nhau ở host port.
- **Security group nối bằng tham chiếu**, không bằng CIDR. Task chỉ nhận port 8000 từ security group của ALB, và ALB chỉ được gửi tới security group của task. Task có IP thay đổi liên tục, nên tham chiếu security group là cách duy nhất viết luật ổn định.
- **Task chỉ ra port 443**. Mọi thứ task cần (ECR, Logs, SSM, S3, DynamoDB) đều đi HTTPS. Đích `0.0.0.0/0` nghe có vẻ rộng, nhưng subnet private không có route ra Internet, nên thực tế chỉ tới được các endpoint.

`deregistration_delay = 30` quan trọng cho deploy: khi ECS rút một task cũ khỏi target group, ALB ngừng gửi request mới tới nó nhưng vẫn đợi các request đang xử lý xong, tối đa 30 giây (mặc định 300 giây làm mỗi lần deploy chậm thêm vài phút).

#### 4. ECS service

##### 4.1. Các tham số

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `desired_count` | Số task service luôn giữ | 2 (mỗi AZ một task) | Tối thiểu 2 cho production để chịu được mất một AZ |
| `capacity_provider_strategy` | Chia task lên Fargate và Fargate Spot | `FARGATE` base 1 weight 1, `FARGATE_SPOT` weight 1 | Môi trường dev, job chịu được gián đoạn: nghiêng hẳn về Spot |
| `network_configuration` | Subnet, security group, có IP public hay không | 2 subnet private, không IP public | Chỉ bật IP public khi không có NAT lẫn endpoint (như Bài 39) |
| `load_balancer` | Container và port mà ECS đăng ký vào target group | `api:8000` | Service có nhiều container: chọn đúng container nhận traffic |
| `deployment_minimum_healthy_percent` | Trong lúc deploy, số task khoẻ không được thấp hơn bao nhiêu % `desired_count` | 100 | Hạ xuống 50 nếu muốn deploy không cần thêm task (tiết kiệm, chấp nhận mất một nửa sức chứa) |
| `deployment_maximum_percent` | Trong lúc deploy, tổng số task được chạy tối đa bao nhiêu % | 200 | Giảm nếu cluster EC2 không còn chỗ cho task thừa |
| `deployment_circuit_breaker` | Dừng và rollback khi task mới liên tục không lên | bật, có rollback | Gần như luôn bật |
| `health_check_grace_period_seconds` | Bỏ qua health check của ALB trong khoảng đầu của task mới | 30 | Ứng dụng khởi động chậm (JVM, nạp model): tăng lên |
| `wait_for_steady_state` | Terraform đợi service ổn định mới báo xong | `true` | Pipeline không muốn chờ: để `false` và tự kiểm tra |

`minimumHealthyPercent = 100` và `maximumPercent = 200` nghĩa là: với 2 task, trong lúc deploy service phải luôn giữ ít nhất 2 task khoẻ, và được chạy tối đa 4 task. ECS chạy 2 task mới trước, đợi chúng healthy trong target group, rồi mới dừng 2 task cũ. Người dùng không bao giờ thấy sức chứa giảm.

Capacity provider strategy đọc như sau: `base = 1` nghĩa là task đầu tiên luôn chạy trên `FARGATE`; các task sau đó chia theo `weight`, ở đây 1:1 giữa `FARGATE` và `FARGATE_SPOT`. Fargate Spot dùng phần sức chứa thừa của AWS, rẻ hơn khoảng 70%, nhưng có thể bị thu hồi với cảnh báo trước 2 phút (task nhận `SIGTERM`). Giữ ít nhất một task trên Fargate thường để service không bao giờ mất hết task cùng lúc vì Spot.

##### 4.2. Terraform

File `infra/ecs/service.tf`:

```hcl
resource "aws_ecs_cluster_capacity_providers" "todo" {
  cluster_name       = aws_ecs_cluster.todo.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]
}

resource "aws_ecs_service" "api" {
  name            = "todo-api"
  cluster         = aws_ecs_cluster.todo.id
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = var.desired_count

  # Task đầu tiên luôn chạy trên Fargate thường; các task thêm chia đều Fargate và Fargate Spot
  capacity_provider_strategy {
    capacity_provider = "FARGATE"
    base              = 1
    weight            = 1
  }
  capacity_provider_strategy {
    capacity_provider = "FARGATE_SPOT"
    weight            = 1
  }

  network_configuration {
    subnets          = data.aws_subnets.private.ids
    security_groups  = [aws_security_group.service.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = 8000
  }

  # Rolling update: luôn giữ đủ 100% task khoẻ, được chạy thêm tới 200% trong lúc deploy
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  # Deploy lỗi (task mới không lên được) thì dừng và tự quay về revision cũ
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # Bỏ qua kết quả health check của ALB trong 30 giây đầu của task mới
  health_check_grace_period_seconds = 30

  propagate_tags        = "SERVICE"
  wait_for_steady_state = true

  depends_on = [aws_lb_listener.https]

  # Sau khi tạo, số task do auto scaling quyết định; Terraform không kéo nó về desired_count
  lifecycle {
    ignore_changes = [desired_count]
  }
}
```

`lifecycle { ignore_changes = [desired_count] }` cần đi cùng auto scaling (mục 7): sau khi service được tạo, số task do auto scaling quyết định. Nếu không có dòng này, mỗi lần `terraform apply` sẽ kéo số task về 2, kể cả khi service đang chịu tải và cần 4.

```text
$ terraform -chdir=infra/ecs apply
...
aws_lb_target_group.api: Creation complete after 1s 
aws_security_group.service: Creation complete after 2s 
aws_security_group.alb: Creation complete after 2s 
aws_vpc_security_group_egress_rule.service_https: Creation complete after 1s 
aws_vpc_security_group_ingress_rule.service_from_alb: Creation complete after 1s 
aws_vpc_security_group_ingress_rule.alb_https: Creation complete after 1s 
aws_vpc_security_group_egress_rule.alb_to_tasks: Creation complete after 1s 
aws_acm_certificate.api: Creation complete after 8s 
aws_ecs_cluster_capacity_providers.todo: Creation complete after 11s 
aws_route53_record.cert_validation["ecs.example.com"]: Creation complete after 32s 
aws_acm_certificate_validation.api: Creation complete after 1s 
aws_lb.api: Creation complete after 2m12s 
aws_lb_listener.https: Creation complete after 1s 
aws_route53_record.api: Creation complete after 33s 
aws_ecs_service.api: Creation complete after 2m9s 
aws_appautoscaling_target.api: Creation complete after 1s 
aws_appautoscaling_policy.cpu: Creation complete after 1s 
Apply complete! Resources: 17 added, 0 changed, 0 destroyed.
```

ALB mất khoảng 2 phút để sẵn sàng; service mất thêm 2 phút vì Terraform đợi cả 2 task chạy và healthy trong target group (`wait_for_steady_state`).

##### 4.3. Kiểm tra service

```text
$ aws ecs describe-tasks --cluster todo --tasks $(aws ecs list-tasks --cluster todo --service-name todo-api --query taskArns --output text) --output json \
    --query "tasks[].{Task:taskArn, Capacity:capacityProviderName, AZ:availabilityZone, IP:containers[0].networkInterfaces[0].privateIpv4Address, Health:healthStatus, Revision:taskDefinitionArn}" \
  | jq -r '(["Task","Capacity","AZ","IP","Health","Revision"]|@tsv), (.[] | [(.Task|split("/")[-1][0:8]), .Capacity, .AZ, .IP, .Health, (.Revision|split("/")[-1])] | @tsv)' | column -t
Task      Capacity      AZ               IP           Health   Revision
3c57c94c  FARGATE_SPOT  ap-southeast-1b  10.0.11.11   HEALTHY  todo-api:3
fdbf9570  FARGATE       ap-southeast-1a  10.0.10.250  HEALTHY  todo-api:3
$ aws elbv2 describe-target-health --target-group-arn $TG --query "TargetHealthDescriptions[].[Target.Id, Target.Port, TargetHealth.State]" --output text
10.0.10.250	8000	healthy
10.0.11.11	8000	healthy
$ for i in 1 2 3 4; do curl -s https://ecs.example.com/api/info | jq -c "{version, host, storage}"; done
{"version":"v6.8","host":"ip-10-0-10-250.ap-southeast-1.compute.internal","storage":"dynamodb"}
{"version":"v6.8","host":"ip-10-0-11-11.ap-southeast-1.compute.internal","storage":"dynamodb"}
{"version":"v6.8","host":"ip-10-0-11-11.ap-southeast-1.compute.internal","storage":"dynamodb"}
{"version":"v6.8","host":"ip-10-0-10-250.ap-southeast-1.compute.internal","storage":"dynamodb"}
```

Đúng như strategy: task thứ nhất (base) chạy trên `FARGATE`, task thứ hai rơi vào `FARGATE_SPOT`. ECS tự chia hai task ra hai AZ. Cả hai có IP private (`10.0.10.x`, `10.0.11.x` là hai subnet private của Bài 9), đã được đăng ký vào target group và `healthy`. Bốn lần gọi API qua `ecs.example.com` lần lượt rơi vào cả hai task (trường `host` khác nhau), cả hai cùng đọc ghi chung bảng DynamoDB.

Task không có IP public mà vẫn kéo được image, ghi log, đọc Parameter Store: mọi lời gọi AWS đi qua endpoint của mục 2.

#### 5. Deploy bản mới không downtime

##### 5.1. Đổi image tag

Bản `v6.9` đã được đẩy lên ECR ở Bài 38. Để deploy, chỉ cần đổi `image_tag` trong `terraform.tfvars`. Terraform tạo một revision mới của task definition và trỏ service sang revision đó:

```text
$ terraform -chdir=infra/ecs plan
...
# aws_ecs_service.api will be updated in-place
    ~ task_definition                    = "arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:3" -> (known after apply)
# aws_ecs_task_definition.api must be replaced
                ~ image                  = "111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6.8" -> "111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6.9"
Plan: 1 to add, 1 to change, 1 to destroy.
Plan: 1 to add, 1 to change, 1 to destroy.
```

Task definition "must be replaced" nghe đáng sợ nhưng chỉ là cách Terraform mô tả revision: revision là bất biến, nên đổi image là đăng ký revision mới (todo-api:4) và đánh dấu revision cũ `INACTIVE`. Service thì chỉ "updated in-place": đổi trường `task_definition`, và việc đó kích hoạt một deployment.

##### 5.2. Theo dõi từ phía người dùng

Để biết người dùng có gặp lỗi trong lúc deploy hay không, `lab/ecs-40/watch.sh` gọi `/api/info` liên tục (khoảng 3 request mỗi giây), cứ 10 giây in số response theo phiên bản, hoặc `HTTP_<mã>` nếu có lỗi:

```bash
# Gọi /api/info liên tục trong lúc deploy, mỗi 10 giây in số request theo version và theo mã lỗi.
# Dùng: DOMAIN=example.com bash watch.sh <số giây>
U=https://ecs.${DOMAIN:?đặt DOMAIN}/api/info; END=$(( $(date +%s) + ${1:-300} ))
while [ $(date +%s) -lt $END ]; do
  W=$(( $(date +%s) + 10 )); out=""
  while [ $(date +%s) -lt $W ]; do
    r=$(curl -s -m 3 -w ' %{http_code}' $U); c=${r##* }
    if [ "$c" = 200 ]; then out+="$(echo "${r% *}" | jq -r .version)"$'\n'; else out+="HTTP_$c"$'\n'; fi
    sleep 0.2
  done
  printf '%s  %s\n' "$(date +%T)" "$(printf '%s' "$out" | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')"
done
```

Chạy `watch.sh` ở một terminal, `terraform apply` ở terminal khác:

```text
$ DOMAIN=example.com bash watch.sh 330
14:22:40  v6.8=29 
14:22:50  v6.8=29 
14:23:00  v6.8=28 
14:23:10  v6.8=27 
14:23:20  v6.8=27 
14:23:30  v6.8=21 v6.9=7 
14:23:40  v6.8=16 v6.9=7 
14:23:50  v6.8=13 v6.9=14 
14:24:00  v6.8=15 v6.9=13 
14:24:10  v6.8=13 v6.9=14 
14:24:20  v6.8=14 v6.9=13 
14:24:30  v6.8=9 v6.9=18 
14:24:40  v6.8=10 v6.9=18 
14:24:50  v6.8=1 v6.9=26 
14:25:00  v6.9=29 
14:25:10  v6.9=26 
14:25:20  v6.9=28 
14:25:30  v6.9=27 
14:25:40  v6.9=27 
14:25:50  v6.9=27 
14:26:00  v6.9=28 
14:26:10  v6.9=27 
14:26:20  v6.9=27 
14:26:30  v6.9=28 
14:26:40  v6.9=28 
14:26:50  v6.9=27 
14:27:00  v6.9=27 
14:27:10  v6.9=27 
14:27:20  v6.9=27 
14:27:30  v6.9=27 
14:27:40  v6.9=28 
14:27:50  v6.9=27 
14:28:00  v6.9=28 
```

Không có dòng `HTTP_` nào: hơn 900 request, không request nào lỗi. Từ 14:23:30 tới 14:24:50 cả hai phiên bản cùng trả lời, rồi chỉ còn `v6.9`. Điều này có hệ quả thực tế: trong lúc rolling update, request liên tiếp của cùng một người dùng có thể rơi vào bản cũ rồi bản mới, nên API và schema dữ liệu phải tương thích cả hai chiều trong khoảng đó (ví dụ thêm cột mới trước, chỉ xoá cột cũ ở lần deploy sau).

##### 5.3. Các bước ECS đã làm

```text
$ aws ecs describe-services --cluster todo --services todo-api --query "reverse(services[0].events[0:14])[].[createdAt,message]" --output text
14:21:26  (service todo-api) (deployment ecs-svc/9033085285070307977) deployment completed.
14:21:26  (service todo-api) has reached a steady state.
14:22:59  (service todo-api) has started 1 tasks: (task b754609426914d1f8e7bb7f80ec428c0).
14:23:19  (service todo-api) registered 1 targets in (target-group todo-ecs-api)
14:23:19  (service todo-api) has started 1 tasks: (task 49dc77b4850943d3b98aec9991f2cdea).
14:23:40  (service todo-api) registered 1 targets in (target-group todo-ecs-api)
14:24:10  (service todo-api) has stopped 1 running tasks: (task 3c57c94cf27e4ed78d906ff9afc9c6a8).
14:24:20  (service todo-api) deregistered 1 targets in (target-group todo-ecs-api)
14:24:20  (service todo-api, taskSet ecs-svc/9033085285070307977) has begun draining connections on 1 tasks.
14:24:30  (service todo-api) has stopped 1 running tasks: (task fdbf95706f9f4c3eb3b2a20d0af7b9b5).
14:24:41  (service todo-api) deregistered 1 targets in (target-group todo-ecs-api)
14:24:41  (service todo-api, taskSet ecs-svc/9033085285070307977) has begun draining connections on 1 tasks.
14:25:42  (service todo-api) (deployment ecs-svc/7840670881898922307) deployment completed.
14:25:42  (service todo-api) has reached a steady state.
```

Đọc theo thời gian:

1. **14:22:59 và 14:23:19**: ECS chạy 2 task mới (lên 4 task, đúng giới hạn `maximumPercent = 200`).
2. **14:23:19 và 14:23:40**: mỗi task mới được đăng ký vào target group ngay khi chạy. ALB bắt đầu health check; cần 2 lần đạt (`healthy_threshold = 2`, cách nhau 10 giây) thì target mới nhận traffic.
3. **14:24:10 và 14:24:30**: chỉ khi task mới đã healthy, ECS mới dừng task cũ, từng task một, để số task khoẻ không bao giờ dưới 2 (`minimumHealthyPercent = 100`).
4. **"begun draining connections"**: task cũ bị rút khỏi target group; ALB đợi request đang chạy xong (tối đa `deregistration_delay = 30` giây) rồi task mới nhận `SIGTERM`.
5. **14:25:42**: deployment completed, service steady state. Tổng cộng khoảng 3 phút cho 2 task.

Trên console, tab **Deployments** của service hiển thị cấu hình deploy đang dùng:

![Cấu hình deployment của service todo-api](/assets/images/post_357/console-01-deploy-config.jpg)

**Deployment controller type: ECS** và **Deployment strategy: Rolling update** là mặc định. ECS còn có các strategy khác: blue/green (chạy song song toàn bộ bản mới, chuyển traffic một lần, giữ bản cũ thêm một khoảng **bake time** để rollback tức thì), canary và linear (chuyển dần một phần traffic). Các strategy này dùng hai target group và listener rule của ALB; trước đây phải dùng CodeDeploy (controller type `CODE_DEPLOY`) để có blue/green. Rolling update là đủ cho đa số API; blue/green đáng dùng khi rollback cần tức thì hoặc muốn chạy test trên bản mới trước khi nhận traffic thật.

#### 6. Deploy bản hỏng: circuit breaker

##### 6.1. Bản hỏng có chủ đích

Image `v6.10-broken` (Bài 38) có `CMD` trỏ tới file `app_v7.py` không tồn tại: build và push đều thành công, chỉ lỗi khi chạy. Đây là kiểu lỗi hay gặp nhất khi deploy: thiếu biến môi trường, sai đường dẫn, thiếu quyền IAM, migration chưa chạy.

```text
$ terraform -chdir=infra/ecs apply     # image_tag = "v6.10-broken"
aws_ecs_task_definition.api: Creation complete after 0s 
aws_ecs_service.api: Modifying... 
...
Error: waiting for ECS Service (arn:aws:ecs:ap-southeast-1:111122223333:service/todo/todo-api) update: Service deployment rolled back because the circuit breaker threshold was exceeded.
```

`terraform apply` thất bại sau khoảng 4 phút với lý do rõ ràng: circuit breaker đã vượt ngưỡng và service đã rollback. Trong khoảng thời gian đó, `watch.sh` cho thấy người dùng không bị ảnh hưởng:

```text
$ DOMAIN=example.com bash watch.sh 600
14:28:26  v6.9=29 
14:28:36  v6.9=28 
14:28:46  v6.9=28 
14:28:56  v6.9=27 
14:29:06  v6.9=28 
14:29:16  v6.9=27 
14:29:26  v6.9=28 
14:29:36  v6.9=27 
14:29:46  v6.9=27 
14:29:56  v6.9=28 
14:30:06  v6.9=27 
14:30:16  v6.9=27 
14:30:26  v6.9=28 
14:30:36  v6.9=27 
14:30:46  v6.9=28 
14:30:56  v6.9=27 
14:31:06  v6.9=27 
14:31:16  v6.9=27 
14:31:26  v6.9=27 
14:31:36  v6.9=28 
14:31:46  v6.9=27 
14:31:56  v6.9=26 
14:32:06  v6.9=28 
14:32:16  v6.9=29 
14:32:26  v6.9=29 
14:32:36  v6.9=27 
14:32:46  v6.9=28 
14:32:56  v6.9=27 
```

Mọi response là `v6.9`, không có lỗi nào. Lý do là `minimumHealthyPercent = 100`: ECS chỉ dừng task cũ khi task mới đã healthy, mà task mới không bao giờ healthy, nên 2 task `v6.9` vẫn phục vụ suốt quá trình.

##### 6.2. Circuit breaker đã làm gì

```text
$ aws ecs describe-services --cluster todo --services todo-api --query "reverse(services[0].events[0:24])[].[createdAt,message]" --output text
14:28:37  (service todo-api) has started 1 tasks: (task 2143e06d64b34c0e958b9bc6e2429a3f).
14:28:58  (service todo-api) has started 1 tasks: (task b6b07240ecc9493098cfbe36387c274f).
14:29:06  (service todo-api) registered 1 targets in (target-group todo-ecs-api)
14:29:18  (service todo-api) deregistered 1 targets in (target-group todo-ecs-api)
14:29:18  (service todo-api, taskSet ecs-svc/5589329363342515952) has begun draining connections on 1 tasks.
14:29:27  (service todo-api) deregistered 1 targets in (target-group todo-ecs-api)
14:29:27  (service todo-api, taskSet ecs-svc/5589329363342515952) has begun draining connections on 1 tasks.
14:30:11  (service todo-api) has started 1 tasks: (task 6a73e77c206243119f9667c5c223d9f1).
14:30:12  (service todo-api) has started 1 tasks: (task 56902e68342d467ab0cd8704303d2a40).
14:30:40  (service todo-api) registered 2 targets in (target-group todo-ecs-api)
14:30:50  (service todo-api) deregistered 1 targets in (target-group todo-ecs-api)
14:30:50  (service todo-api, taskSet ecs-svc/5589329363342515952) has begun draining connections on 1 tasks.
14:31:00  (service todo-api) deregistered 1 targets in (target-group todo-ecs-api)
14:31:00  (service todo-api, taskSet ecs-svc/5589329363342515952) has begun draining connections on 1 tasks.
14:31:33  (service todo-api) has started 1 tasks: (task 11d575642f5244cca8de2b8d719dfb3b).
14:31:33  (service todo-api) has started 1 tasks: (task 6f6ce5051659453581e1e9903f88038e).
14:31:46  (service todo-api) (deployment ecs-svc/5589329363342515952) deployment failed: tasks failed to start.
14:31:46  (service todo-api) rolling back to deployment ecs-svc/7840670881898922307.
14:31:52  (service todo-api) registered 2 targets in (target-group todo-ecs-api)
14:31:52  (service todo-api) stopped 2 pending tasks.
14:32:03  (service todo-api) deregistered 2 targets in (target-group todo-ecs-api)
14:32:12  (service todo-api, taskSet ecs-svc/5589329363342515952) has begun draining connections on 2 tasks.
```

ECS thử 2 task mới (14:28), cả hai chết ngay sau khi chạy và bị rút khỏi target group. ECS thử lại 2 task (14:30), rồi 2 task nữa (14:31). Khi số task hỏng vượt ngưỡng, circuit breaker đánh dấu deployment thất bại (`deployment failed: tasks failed to start`) và tạo một deployment quay về `ecs-svc/7840670881898922307`, chính là deployment `v6.9` của mục 5.

Ngưỡng của circuit breaker bằng một nửa `desiredCount`, tối thiểu 3 và tối đa 200 task hỏng. Với `desiredCount = 2`, ngưỡng là 3; ECS khởi động task theo cặp nên đếm được 4 trước khi dừng. Không có circuit breaker, ECS sẽ thử chạy task mới mãi mãi, vừa tốn tiền vừa để service ở trạng thái deploy dở.

Trạng thái hai deployment ngay sau khi rollback:

```text
$ aws ecs describe-services --cluster todo --services todo-api --query "services[0].deployments[].{status:status, rollout:rolloutState, reason:rolloutStateReason, taskDef:taskDefinition, running:runningCount, failed:failedTasks}"
[
    {
        "status": "PRIMARY",
        "rollout": "IN_PROGRESS",
        "reason": "ECS deployment circuit breaker: rolling back to deploymentId ecs-svc/7840670881898922307.",
        "taskDef": "arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:4",
        "running": 2,
        "failed": 0
    },
    {
        "status": "DRAINING",
        "rollout": "FAILED",
        "reason": "ECS deployment circuit breaker: tasks failed to start.",
        "taskDef": "arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:5",
        "running": 0,
        "failed": 4
    }
]
```

Deployment của revision 5 (bản hỏng) có `rolloutState = FAILED`, `failedTasks = 4`. Deployment mới trỏ về revision 4 (`v6.9`) và đã có sẵn 2 task đang chạy, nên rollback gần như tức thì: không cần khởi động task nào.

Lý do task hỏng nằm ở task đã dừng và log của nó:

```text
$ aws ecs describe-tasks --cluster todo --tasks 2143e06d64b34c0e958b9bc6e2429a3f \
    --query "tasks[0].{taskDef:taskDefinitionArn, stopCode:stopCode, stoppedReason:stoppedReason, exitCode:containers[0].exitCode}"
{
    "taskDef": "arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:5",
    "stopCode": "EssentialContainerExited",
    "stoppedReason": "Essential container in task exited",
    "exitCode": 2
}
$ aws logs tail /ecs/todo-api --since 15m --format short --log-stream-name-prefix api/api/2143e06d
2026-12-14T07:28:53 python: can't open file '/app/app_v7.py': [Errno 2] No such file or directory
```

`EssentialContainerExited` cùng exit code 2 và một dòng log Python chỉ thẳng vào nguyên nhân. Đây là thứ tự nên đọc khi deploy thất bại: service events, rồi `stoppedReason` của task, rồi log của container.

Tab **Deployments** trên console ghi lại cả lịch sử:

![Lịch sử deployment: bản hỏng được rollback](/assets/images/post_357/console-02-deployments.jpg)

##### 6.3. Sau rollback, Terraform vẫn nhớ bản hỏng

Circuit breaker sửa service, không sửa Terraform. State của Terraform vẫn ghi task definition là revision 5 (`v6.10-broken`), vì apply đã tạo revision đó trước khi thất bại. Lần `apply` tiếp theo, nếu `terraform.tfvars` vẫn để `v6.10-broken`, Terraform sẽ lại deploy bản hỏng. Cách đúng là sửa mã nguồn (ở đây là đưa `image_tag` về `v6.9`) rồi apply:

```text
$ terraform -chdir=infra/ecs plan      # image_tag = "v6.9"
    ~ task_definition                    = "arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:4" -> (known after apply)
                ~ image                  = "111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6.10-broken" -> "111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6.9"
Plan: 1 to add, 1 to change, 1 to destroy.

$ terraform -chdir=infra/ecs apply
...
Apply complete! Resources: 1 added, 1 changed, 1 destroyed.
```

Kết quả là revision 6, cùng image với revision 4, và một lần rolling update nữa. Trong pipeline CI/CD (Bài 49), bước deploy cần coi việc circuit breaker rollback là deploy thất bại và báo đỏ, không im lặng coi như xong.

#### 7. Auto scaling cho service

##### 7.1. Service Auto Scaling

ECS service không tự đổi số task. Việc đó do **Application Auto Scaling** làm: nó điều chỉnh thuộc tính `ecs:service:DesiredCount` của service, giống cách Auto Scaling group điều chỉnh desired capacity của nhóm EC2 ở Bài 19. Các kiểu policy cũng tương tự: target tracking, step scaling, scheduled scaling, và predictive scaling.

Target tracking là kiểu đơn giản nhất: chọn một metric và một giá trị đích, Application Auto Scaling tự tạo alarm và tự tính số task cần có. Ba metric có sẵn cho ECS: CPU trung bình (`ECSServiceAverageCPUUtilization`), memory trung bình (`ECSServiceAverageMemoryUtilization`) và số request mỗi target của ALB (`ALBRequestCountPerTarget`). Với API, request mỗi target thường phản ánh tải tốt hơn CPU; lab dùng CPU vì dễ quan sát.

```hcl
# Auto scaling: 2 tới 4 task, giữ CPU trung bình quanh cpu_target (50%)
resource "aws_appautoscaling_target" "api" {
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.todo.name}/${aws_ecs_service.api.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = 2
  max_capacity       = 4
}

resource "aws_appautoscaling_policy" "cpu" {
  name               = "todo-api-cpu"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  policy_type        = "TargetTrackingScaling"

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
    target_value       = var.cpu_target
    scale_out_cooldown = 60
    scale_in_cooldown  = 120
  }
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `min_capacity`, `max_capacity` | Giới hạn số task auto scaling được đặt | 2 và 4 | `max` là trần chi phí; đặt theo giới hạn của database và ngân sách |
| `target_value` | Giá trị metric muốn giữ | CPU 50% (tạm hạ 5% để thử) | Thấp hơn nếu muốn dư sức chứa cho tải tăng đột ngột |
| `scale_out_cooldown` | Sau một lần scale out, đợi bao lâu mới scale out tiếp | 60 giây | Task khởi động chậm: tăng lên |
| `scale_in_cooldown` | Sau một lần scale in, đợi bao lâu mới scale in tiếp | 120 giây | Tải dao động: tăng để tránh thêm bớt task liên tục |

##### 7.2. Tạo tải để thấy scale out

Lần thử đầu, `ab` với 16 kết nối song song gọi `/api/info` trong 7 phút, khoảng 86 request mỗi giây. CPU trung bình của service chỉ lên khoảng 9%: `/api/info` là endpoint rất nhẹ, và phần lớn thời gian của mỗi request (khoảng 190 ms) là đường mạng từ máy tôi tới Singapore, không phải CPU của task. Tải này không bao giờ chạm 50%.

Thay vì tạo tải lớn hơn (tốn tiền, và lab không có công cụ tải đặt trong AWS), tôi tạm hạ `target_value` xuống 5 bằng biến `cpu_target` trong `terraform.tfvars`. Target tracking tạo hai alarm trong CloudWatch:

```text
$ aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-service/todo/todo-api \
    --query "MetricAlarms[].[AlarmName, ComparisonOperator, Threshold, EvaluationPeriods, Period]" --output text
TargetTracking-service/todo/todo-api-AlarmHigh	GreaterThanThreshold	5.0	3	60
TargetTracking-service/todo/todo-api-AlarmLow	LessThanThreshold	4.5	15	60
```

- **AlarmHigh**: CPU lớn hơn 5% trong 3 phút liên tiếp thì scale out.
- **AlarmLow**: CPU nhỏ hơn 4,5% (90% của target) trong 15 phút liên tiếp thì scale in.

Sự lệch giữa hai alarm là cố ý: scale out nhanh để người dùng không bị chậm, scale in chậm để không bớt task rồi lại phải thêm ngay. Hai alarm này do Application Auto Scaling quản lý; không sửa và không xoá chúng bằng tay.

Chạy lại `ab` thêm 8 phút, đồng thời theo dõi số task và CPU mỗi 30 giây:

```text
14:49:39  desired/running=2	2  cpu=1.6%
14:50:10  desired/running=2	2  cpu=2.5%
14:50:41  desired/running=2	2  cpu=2.5%
14:51:11  desired/running=2	2  cpu=4.8%
14:51:42  desired/running=2	2  cpu=7.7%
14:52:13  desired/running=2	2  cpu=7.7%
14:52:44  desired/running=2	2  cpu=7.4%
14:53:15  desired/running=2	2  cpu=7.4%
14:53:46  desired/running=2	2  cpu=7.9%
14:54:17  desired/running=2	2  cpu=7.9%
14:54:48  desired/running=2	2  cpu=7.7%
14:55:19  desired/running=4	2  cpu=7.7%
14:55:51  desired/running=4	3  cpu=7.6%
14:56:22  desired/running=4	4  cpu=7.6%
14:56:53  desired/running=4	4  cpu=5.2%
14:57:24  desired/running=4	4  cpu=5.2%
14:57:55  desired/running=4	4  cpu=5.9%
14:58:26  desired/running=4	4  cpu=5.9%
14:58:57  desired/running=4	4  cpu=4.2%
14:59:27  desired/running=4	4  cpu=4.2%
...
15:14:24  desired/running=4	4  cpu=1.5%
```

CPU vượt 5% từ khoảng 14:51. Sau 3 phút trên ngưỡng, lúc 14:55 auto scaling đặt `desiredCount = 4`: không thêm từng task, mà tính thẳng số task cần để CPU về gần 5% (2 task ở 7,7% tương đương khoảng 3,1 task ở 5%, làm tròn lên 4). Hai task mới chạy trong khoảng 1 phút; khi tải chia cho 4 task, CPU trung bình giảm về quanh 5%.

```text
$ aws application-autoscaling describe-scaling-activities --service-namespace ecs --resource-id service/todo/todo-api \
    --query "ScalingActivities[].[StartTime, StatusCode, Description, Cause]" --output text
2026-12-14T14:55:05.817000+07:00	InProgress	Setting desired count to 4.	monitor alarm TargetTracking-service/todo/todo-api-AlarmHigh in state ALARM triggered policy todo-api-cpu
$ aws ecs describe-tasks --cluster todo --tasks $(aws ecs list-tasks --cluster todo --service-name todo-api --query taskArns --output text) --output json \
    --query "tasks[].{Task:taskArn, Capacity:capacityProviderName, AZ:availabilityZone, Started:startedAt}" \
  | jq -r '(["Task","Capacity","AZ","Started"]|@tsv), (.[] | [(.Task|split("/")[-1][0:8]), .Capacity, .AZ, (.Started|split("T")[1][0:8])] | @tsv)' | column -t
Task      Capacity      AZ               Started
202328e3  FARGATE       ap-southeast-1a  14:34:09
3df411ea  FARGATE_SPOT  ap-southeast-1b  14:36:50
610d544b  FARGATE_SPOT  ap-southeast-1a  14:56:00
df5126b7  FARGATE       ap-southeast-1b  14:55:36
```

Hai task mới tiếp tục theo capacity provider strategy: một trên `FARGATE`, một trên `FARGATE_SPOT`, ở hai AZ khác nhau.

Một ghi chú về kết quả `ab`: nó báo khoảng 2.000 "Failed requests", nhưng đều là loại `Length`. `ab` coi response có độ dài khác response đầu tiên là lỗi, và trường `host` trong JSON có độ dài khác nhau giữa các task (`ip-10-0-10-250` so với `ip-10-0-11-11`). Không có dòng `Non-2xx responses`: mọi request đều trả 200.

##### 7.3. Scale in

Tải dừng lúc 14:57:38. CPU về khoảng 1,5%, nhưng service giữ 4 task thêm 18 phút:

```text
$ aws application-autoscaling describe-scaling-activities --service-namespace ecs --resource-id service/todo/todo-api \
    --query "ScalingActivities[].[StartTime, StatusCode, Description, Cause]" --output text
2026-12-14T15:15:26+07:00	InProgress	Setting desired count to 3.	monitor alarm TargetTracking-service/todo/todo-api-AlarmLow in state ALARM triggered policy todo-api-cpu
2026-12-14T14:55:05+07:00	Successful	Setting desired count to 4.	monitor alarm TargetTracking-service/todo/todo-api-AlarmHigh in state ALARM triggered policy todo-api-cpu
```

AlarmLow cần 15 phút liên tiếp dưới ngưỡng, rồi auto scaling chỉ bớt một task (4 xuống 3). Lần bớt tiếp theo lại phải đợi alarm và cooldown. Scale in thận trọng như vậy để không cắt sức chứa khi tải chỉ tạm giảm. Khi bớt task, ECS rút task khỏi target group và đợi `deregistration_delay` như lúc deploy, nên request đang chạy không bị cắt.

Sau khi thử xong, tôi bỏ dòng `cpu_target = 5` để target về mặc định 50%.

Hai việc cần nhớ khi dùng auto scaling với Terraform: `ignore_changes = [desired_count]` trên service (mục 4.2), và `min_capacity` nên bằng `desired_count` ban đầu. Nếu ECS chạy trên EC2 thay vì Fargate, còn phải scale cả cụm máy: capacity provider gắn với Auto Scaling group có **managed scaling** tự thêm EC2 khi task mới không còn chỗ chạy.

#### 8. ECS so với App Runner, Elastic Beanstalk, EKS và Lambda

Todo API giờ đã chạy trên ECS với đủ các tính năng của production. AWS còn vài cách khác để chạy cùng container đó; mỗi cách đổi bớt quyền kiểm soát lấy ít việc vận hành hơn, hoặc ngược lại.

| | App Runner | Elastic Beanstalk | ECS (Fargate) | EKS | Lambda |
|---|---|---|---|---|---|
| Bạn đưa vào | Image hoặc mã nguồn | Mã nguồn hoặc image | Task definition | Manifest Kubernetes | Hàm hoặc image |
| Bạn tự lo | Gần như không có gì | Chọn platform, cấu hình môi trường | Service, ALB, VPC, IAM, scaling | Cluster, add-on, node, mọi thứ của Kubernetes | Hàm và cấu hình |
| Load balancer, HTTPS | Có sẵn | Tạo giúp (ALB trong môi trường) | Tự tạo ALB | Tự cài AWS Load Balancer Controller | Function URL hoặc API Gateway |
| Mạng riêng | Kết nối vào VPC qua VPC connector | Trong VPC | Trong VPC (awsvpc) | Trong VPC | Tuỳ chọn VPC |
| Giá cố định | Phí bộ nhớ của instance khi không có request | EC2 và ALB bên dưới | Không (trả theo task) | 0,10 USD mỗi giờ mỗi cluster, cộng node | Không |
| Hợp với | API, web nhỏ, cần chạy ngay | App truyền thống muốn ít cấu hình | Đa số workload container trên AWS | Đội đã dùng Kubernetes, cần đa cloud hoặc hệ sinh thái K8s | Xử lý theo sự kiện, tải không đều |

Một vài lưu ý khi chọn:

- **App Runner**: tài liệu của App Runner hiện ghi rõ dịch vụ không còn nhận khách hàng mới; khách hàng đang dùng vẫn chạy tiếp được, và AWS gợi ý người mới dùng ECS Express Mode (ECS tự tạo ALB, HTTPS, auto scaling từ một image). Đề SAA vẫn có thể nhắc App Runner như "cách đơn giản nhất để chạy web app container mà không quản lý hạ tầng".
- **Elastic Beanstalk**: bên dưới vẫn là EC2, Auto Scaling group và ALB do Beanstalk tạo trong CloudFormation stack của nó. Đề hay hỏi Beanstalk với các kiểu deploy (all at once, rolling, rolling with additional batch, immutable, blue/green bằng cách đổi CNAME).
- **EKS**: chọn khi tổ chức đã đầu tư vào Kubernetes (Helm chart, operator, công cụ quan sát) hoặc cần chạy cùng manifest ở nhiều nơi. Chỉ để chạy vài API trên AWS, ECS ít việc vận hành hơn nhiều. EKS cũng chạy được trên Fargate.
- **Lambda**: nếu todo API chuyển thành các hàm xử lý theo request, không cần trả tiền cho task chạy cả khi không có ai dùng. Bài 41 tới 43 làm đúng việc này.

#### 9. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** `lab/ecs-40/check-40.sh` kiểm tra sáu điều: service ổn định, task nằm trong subnet private, mọi target healthy, HTTPS trả 200 với chứng chỉ hợp lệ, circuit breaker bật, auto scaling đúng cấu hình:

```text
$ DOMAIN=example.com bash lab/ecs-40/check-40.sh
PASS  1. service ACTIVE, 3/3 task chạy, không có deploy dở
PASS  2. mọi task nằm trong subnet private
PASS  3. target group: 3 healthy
PASS  4. https://ecs.example.com/api/info trả 200, chứng chỉ hợp lệ
PASS  5. circuit breaker bật, có rollback
PASS  6. auto scaling 2–4 task, target CPU 50%
Kết quả: 6 PASS, 0 FAIL
```

Lúc chạy script, service còn 3 task vì đang scale in dần sau thử nghiệm tải.

**Mức 2, tự làm lại.** Đổi `deployment_minimum_healthy_percent = 50` và `deployment_maximum_percent = 100`, deploy một bản mới trong lúc chạy `watch.sh`. Số task giảm xuống còn mấy trong lúc deploy? Có request nào lỗi không? Rồi thử thay policy CPU bằng `ALBRequestCountPerTarget` (cần `resource_label` ghép từ ARN suffix của ALB và target group).

**Mức 3, trả lời không cần console.** Vì sao task trong private subnet với endpoint `ecr.api`, `ecr.dkr` nhưng thiếu gateway endpoint S3 lại không chạy được? Khi circuit breaker đã rollback, vì sao `terraform apply` lần sau vẫn có thể deploy lại bản hỏng? Với `desiredCount = 2`, `minimumHealthyPercent = 100`, `maximumPercent = 200`, trong lúc deploy service có tối đa bao nhiêu task?

#### 10. Dọn tài nguyên

ALB và interface endpoint tính tiền theo giờ, nên xoá ngay sau lab. Stack `infra/ecs` gồm cả phần của Bài 39 (cluster, task definition, role, log group) và Bài 40 (ALB, service, auto scaling), xoá chung một lần. Bảng DynamoDB, cấu hình Parameter Store và kho ECR cũng xoá: Bài 49 (CI/CD) sẽ tạo lại và build image từ `Dockerfile`.

```text
$ terraform -chdir=infra/ecs destroy
...
aws_ecs_service.api: Destruction complete after 3m32s
Destroy complete! Resources: 27 destroyed.
$ terraform -chdir=infra/dynamodb destroy
...
Destroy complete! Resources: 1 destroyed.
$ terraform -chdir=infra/config destroy
...
Destroy complete! Resources: 3 destroyed.
$ terraform -chdir=infra/ecr destroy
...
Destroy complete! Resources: 3 destroyed.
$ terraform -chdir=infra/network apply     # enable_ecs_endpoints = false
...
Apply complete! Resources: 0 added, 0 changed, 6 destroyed.
$ docker logout 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com
Removing login credentials for 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com
$ aws ec2 describe-vpc-endpoints --query "VpcEndpoints[].ServiceName" --output text
com.amazonaws.ap-southeast-1.s3	com.amazonaws.ap-southeast-1.dynamodb
```

Xoá service mất hơn 3 phút: Terraform đặt `desiredCount = 0`, đợi task drain khỏi target group rồi mới xoá service. Chỉ còn hai gateway endpoint S3 và DynamoDB của VPC, không tính phí.

#### Tóm tắt

- ECS **service** giữ đủ `desiredCount` task, thay task hỏng, đăng ký task vào target group và điều khiển deploy. `run-task` chỉ hợp cho job chạy một lần.
- Task trong private subnet cần đường tới ECR (`ecr.api`, `ecr.dkr`, gateway S3 cho layer), CloudWatch Logs và các dịch vụ ứng dụng gọi: hoặc NAT Gateway, hoặc VPC endpoint. Interface endpoint tính tiền theo giờ ở mỗi AZ, nên với ít dữ liệu, chúng có thể đắt hơn một NAT.
- Fargate dùng network mode `awsvpc`: target group phải là kiểu `ip`; security group của task chỉ nhận traffic từ security group của ALB.
- Rolling update đi theo `minimumHealthyPercent` và `maximumPercent`. Với 100 và 200, ECS chạy đủ task mới và đợi chúng healthy rồi mới dừng task cũ: người dùng không gặp lỗi. Trong lúc deploy, hai phiên bản cùng phục vụ.
- Circuit breaker với rollback dừng một deployment hỏng sau khoảng nửa `desiredCount` (tối thiểu 3) task thất bại và quay về deployment thành công gần nhất. Terraform vẫn giữ revision hỏng trong state, phải sửa mã nguồn rồi apply lại.
- Capacity provider strategy chia task giữa Fargate và Fargate Spot bằng `base` và `weight`; giữ `base` trên Fargate thường cho phần sức chứa tối thiểu.
- Service Auto Scaling là Application Auto Scaling trên `DesiredCount`; target tracking tạo hai alarm (scale out nhanh, scale in chậm). Dùng `ignore_changes = [desired_count]` để Terraform không giành quyền với auto scaling.
- Chọn nền tảng: ECS cho đa số container trên AWS, EKS khi cần Kubernetes, Beanstalk cho app truyền thống ít cấu hình, Lambda cho xử lý theo sự kiện.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Chạy container không quản lý server | ECS hoặc EKS trên Fargate |
| Đội đã dùng Kubernetes, muốn chạy trên AWS | EKS |
| Nhiều container trên một EC2 cần chung một ALB, port động | ECS EC2 launch type, network mode `bridge`, dynamic port mapping, target group kiểu `instance` |
| Task Fargate phía sau ALB | Target group kiểu `ip` (awsvpc) |
| Task trong private subnet không kéo được image | Thiếu NAT Gateway hoặc VPC endpoint `ecr.api`, `ecr.dkr` và gateway S3 |
| Mỗi task cần quyền IAM khác nhau | Task role (không phải instance role, không phải execution role) |
| ECS tự tăng số task theo tải | Service Auto Scaling (Application Auto Scaling), target tracking theo CPU, memory hoặc request count mỗi target |
| ECS trên EC2 thiếu chỗ cho task mới | Capacity provider với Auto Scaling group và managed scaling |
| Giảm chi phí cho task chịu được gián đoạn | Fargate Spot |
| Deploy mới hỏng phải tự quay về | Deployment circuit breaker với rollback, hoặc blue/green |
| Chạy song song bản mới, chuyển traffic một lần, rollback tức thì | Blue/green deployment (ECS hoặc CodeDeploy) |
| Cách đơn giản nhất deploy web app, AWS lo hết hạ tầng | Elastic Beanstalk hoặc App Runner |
| Lưu file dùng chung giữa nhiều task | EFS mount vào task definition |

#### Câu hỏi ôn tập

**1.** Một công ty chạy service ECS trên Fargate trong private subnet, không có NAT Gateway. Task mới luôn dừng với lỗi `CannotPullContainerError` và timeout khi kết nối tới ECR. Công ty đã tạo interface endpoint `ecr.api` và `ecr.dkr`. Còn thiếu gì?

A. Interface endpoint cho ECS
B. Gateway endpoint cho S3
C. IP public cho task
D. Repository policy cho phép tài khoản kéo image

<details markdown="1">
<summary>Đáp án</summary>

**B.** Layer của image ECR được lưu trên S3. Không có gateway endpoint S3 (hoặc NAT), task lấy được manifest qua `ecr.dkr` nhưng không tải được layer. C sai: subnet private không có route tới Internet Gateway, nên IP public cũng không giúp task ra được Internet. D không liên quan khi image cùng tài khoản.

</details>

**2.** Service ECS có `desiredCount = 4`, `minimumHealthyPercent = 50`, `maximumPercent = 100`. Khi deploy revision mới, ECS làm gì?

A. Chạy thêm 4 task mới rồi dừng 4 task cũ
B. Dừng 2 task cũ, chạy 2 task mới, lặp lại
C. Dừng cả 4 task cũ rồi chạy 4 task mới
D. Không deploy được vì `maximumPercent` phải lớn hơn 100

<details markdown="1">
<summary>Đáp án</summary>

**B.** `maximumPercent = 100` không cho chạy quá 4 task, nên ECS phải dừng task cũ trước. `minimumHealthyPercent = 50` cho phép giảm xuống 2 task khoẻ, nên ECS dừng 2, chạy 2 mới, đợi healthy rồi làm tiếp với 2 còn lại. Cách này không cần thêm sức chứa nhưng giảm một nửa năng lực phục vụ trong lúc deploy.

</details>

**3.** Ứng dụng trên ECS Fargate cần ghi vào một bảng DynamoDB. Cách cấp quyền nào đúng và an toàn nhất?

A. Gắn policy DynamoDB vào task execution role
B. Gắn policy DynamoDB vào task role trong task definition
C. Đặt access key vào biến môi trường trong task definition
D. Gắn policy vào instance profile của EC2

<details markdown="1">
<summary>Đáp án</summary>

**B.** Task role là quyền của code trong container. Execution role là quyền của ECS agent để kéo image, ghi log, đọc secret khi khởi động task. Access key cố định trong biến môi trường là cách làm không an toàn. Fargate không có instance profile mà bạn quản lý.

</details>

**4.** Một team muốn mỗi lần deploy lên ECS, nếu task của bản mới không khởi động được thì service tự quay về bản trước mà không cần người can thiệp, và giữ cách deploy rolling update. Cần bật gì?

A. Health check grace period
B. Deployment circuit breaker với rollback
C. Service Auto Scaling
D. ECS Exec

<details markdown="1">
<summary>Đáp án</summary>

**B.** Circuit breaker theo dõi số task thất bại của deployment; khi vượt ngưỡng, nó đánh dấu deployment thất bại và, nếu bật rollback, tự deploy lại bản thành công gần nhất. A chỉ trì hoãn health check của ALB cho task mới. C thay đổi số task theo tải. D để chạy lệnh trong container.

</details>

**5.** Một công ty chạy worker xử lý video trên ECS Fargate. Job có thể chạy lại nếu bị ngắt. Họ muốn giảm chi phí tối đa nhưng luôn còn ít nhất 2 task chạy. Cấu hình nào phù hợp?

A. Toàn bộ task trên Fargate, mua Compute Savings Plans
B. Capacity provider strategy: `FARGATE` base 2, `FARGATE_SPOT` weight cao
C. Toàn bộ task trên Fargate Spot
D. Chuyển sang EC2 On-Demand

<details markdown="1">
<summary>Đáp án</summary>

**B.** `base = 2` trên Fargate thường đảm bảo luôn có 2 task không bị thu hồi; phần còn lại chạy trên Fargate Spot với giá thấp hơn nhiều, phù hợp với job chạy lại được. C rẻ nhất nhưng có thể mất cả 2 task cùng lúc. A giảm giá ít hơn Spot.

</details>

Bài tiếp theo chuyển sang serverless: **Bài 41** chạy todo API trên AWS Lambda, đi qua mọi tham số của một function (runtime, handler, memory, timeout, biến môi trường, layer) và so với task Fargate vừa dùng.
