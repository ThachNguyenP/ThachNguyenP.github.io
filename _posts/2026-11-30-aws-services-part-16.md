---
layout: post
title:  "239. AWS cho backend developer (Bài 16: Load balancer phần 1: target group, health check, listener; đặt API sau ALB)."
date:   2026-11-30 10:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ELB, ALB, Load Balancer, Target Group, Health Check, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 16
---
Ở phần EC2 (Bài 12–15), todo API chạy trên **một máy** có IP public. Cách này có ba vấn đề:

1. Máy đó hỏng thì API cũng ngừng phục vụ.
2. Muốn thêm máy thứ hai thì người dùng phải biết thêm một địa chỉ nữa.
3. Máy phải mở cổng ra Internet, nên ai cũng gửi request thẳng tới máy được.

**Load balancer** giải quyết cả ba. Người dùng chỉ biết **một tên DNS**. Load balancer nhận request rồi chia cho các máy phía sau, và tự bỏ qua máy nào unhealthy. Các máy thì nằm trong **subnet private**, không có IP public.

Bài này dựng một **Application Load Balancer (ALB)** trước hai máy API ở hai AZ, rồi thử làm hỏng từng phần để xem ALB phản ứng thế nào.

> **Trong bài này**
> - Bạn sẽ làm được: phân biệt bốn loại load balancer của AWS; tạo **target group** có health check; tạo **ALB** và **listener**; đặt hai máy API ở subnet private sau ALB; xem ALB chia request; thử ba sự cố: tắt máy đột ngột, rút máy đúng cách (**draining**), health check sai đường dẫn; dựng lại tất cả bằng Terraform.
> - Lab: 45 phút. Chi phí: khoảng **0,06 USD mỗi giờ** khi chạy (ALB 0,0252, hai IPv4 public của ALB 0,01, hai máy `t4g.micro` 0,0212). Cả bài khoảng 0,1 USD.
> - Đề thi SAA-C03: D2 (kiến trúc chịu lỗi: nhiều AZ, health check) và D3 (hiệu năng): câu hỏi chọn loại load balancer gần như đề nào cũng có.

> **Thuật ngữ trong bài**
> - **Load balancer**: điểm vào duy nhất, chia request cho nhiều máy phía sau.
> - **ELB** (Elastic Load Balancing): tên chung của dịch vụ load balancer của AWS. ALB, NLB, GWLB là các loại ELB.
> - **Listener**: cổng và giao thức load balancer lắng nghe, ví dụ HTTP:80.
> - **Target**: một đích nhận request: một máy EC2, một IP, một hàm Lambda.
> - **Target group**: nhóm các target cùng làm một việc, kèm cách kiểm tra sức khoẻ của chúng.
> - **Health check**: request load balancer tự gửi định kỳ tới từng target để biết target còn healthy không.
> - **Deregistration delay** (còn gọi là *connection draining*): thời gian load balancer chờ các request đang chạy xong trước khi rút hẳn một target.

#### 1. Load balancer làm gì

##### 1.1. Bốn loại load balancer

AWS có bốn loại. Giá ở Singapore lấy từ Price List API:

```bash
aws pricing get-products --region us-east-1 --service-code AWSELB \
  --filters Type=TERM_MATCH,Field=location,Value="Asia Pacific (Singapore)" \
  --query "PriceList[]" --output text | jq -r '.terms.OnDemand[].priceDimensions[] | "\(.pricePerUnit.USD) \(.unit) \(.description)"' | sort -u
```

<details markdown="1">
<summary>Kết quả (rút gọn)</summary>

```
0.0252000000 Hrs $0.0252 per Application LoadBalancer-hour (or partial hour)
0.0080000000 LCU-Hrs $0.008 per used Application load balancer capacity unit-hour (or partial hour)
0.0252000000 Hrs $0.0252 per Network LoadBalancer-hour (or partial hour)
0.0060000000 LCU-Hrs $0.006 per used Network load balancer capacity unit-hour (or partial hour)
0.0140000000 Hrs $0.0140 per Gateway LoadBalancer-hour (or partial hour) in Asia Pacific (Singapo
0.0040000000 LCU-Hrs $0.0040 per used Gateway load balancer capacity unit-hour (or partial hour) in A
0.0280000000 Hrs $0.028 per LoadBalancer-hour (or partial hour)
0.0080000000 GB $0.008 per GB Data Processed by the LoadBalancer
```
</details>

| Loại | Làm việc ở tầng | Hiểu được gì | Giá (Singapore) | Dùng khi |
|---|---|---|---|---|
| **Application LB (ALB)** | 7 (HTTP) | HTTP, HTTPS, gRPC, WebSocket: đọc được path, host, header, cookie | 0,0252 USD/giờ + 0,008 USD/LCU-giờ | Web, REST API, microservice. **Bài này** |
| **Network LB (NLB)** | 4 (TCP/UDP) | Chỉ thấy IP và cổng. Nhanh, có IP tĩnh mỗi AZ | 0,0252 USD/giờ + 0,006 USD/LCU-giờ | Giao thức không phải HTTP, cần IP cố định, độ trễ cực thấp. Bài 17 |
| **Gateway LB (GWLB)** | 3 (IP) | Chuyển nguyên gói tin qua các máy firewall, IDS | 0,014 USD/giờ + 0,004 USD/LCU-giờ | Gắn thiết bị bảo mật của bên thứ ba. Bài 17 |
| **Classic LB** | 4 và 7 | Kiểu cũ, ít tính năng | 0,028 USD/giờ + 0,008 USD/GB | Không dùng cho hệ thống mới |

**LCU** (Load Balancer Capacity Unit) đo lượng việc load balancer làm: số kết nối mới, số kết nối đang mở, số byte xử lý và số rule phải đánh giá; trong bốn thứ đó, thứ nào cao nhất thì tính theo thứ đó. Lab chỉ có vài chục request nên phần LCU gần như bằng 0. Ngoài ra, ALB internet-facing có **một IPv4 public ở mỗi AZ**, mỗi IP 0,005 USD/giờ như mọi IPv4 public khác (Bài 15, mục 3).

##### 1.2. Ba khối: listener, target group, target

![Sơ đồ: trình duyệt gọi HTTP cổng 80 tới tên DNS của ALB. Trong VPC todo-vpc 10.0.0.0/16 có hai AZ ap-southeast-1a và 1b, mỗi AZ có subnet public (todo-public-a 10.0.0.0/24, todo-public-b 10.0.1.0/24) và subnet private (todo-private-a 10.0.10.0/24, todo-private-b 10.0.11.0/24). ALB todo-alb nằm trải qua hai subnet public, mỗi AZ một node, listener HTTP:80 forward tới target group todo-api-tg, SG todo-alb-sg mở cổng 80 cho 0.0.0.0/0. Target group bao hai máy EC2 todo-api-a 10.0.10.162 và todo-api-b 10.0.11.55 ở hai subnet private, app nghe cổng 8000, SG todo-app-sg chỉ nhận 8000 từ SG ALB. Mũi tên liền: request cổng 8000; mũi tên nét đứt xanh: GET /health mỗi 10 giây]({{ site.baseurl }}/assets/images/post_239/alb-flow.svg)

Đọc từ trên xuống:

1. Trình duyệt hỏi DNS tên của ALB và nhận về các IP của **ALB node** (mỗi AZ một node).
2. **Listener** HTTP:80 nhận request. Mỗi listener có một **hành động mặc định** và có thể có thêm **rule** (Bài 17). Ở đây chỉ có hành động mặc định: *forward* tới target group `todo-api-tg`.
3. **Target group** chọn một target **healthy** và gửi request tới cổng 8000 của nó.
4. Song song, ALB gửi `GET /health` tới từng target theo chu kỳ. Target trả lỗi vài lần liên tiếp thì bị đánh dấu **unhealthy** và không nhận request nữa.

Thứ tự tạo ngược lại: máy trước, target group sau, rồi tới ALB, cuối cùng là listener nối ALB với target group.

#### 2. Chuẩn bị: hai SG và hai máy private

##### 2.1. Hai Security Group nối nhau

Hai SG, một cho ALB, một cho máy. SG của máy **không mở cho IP nào**, chỉ cho **SG của ALB** (cách tham chiếu SG ở Bài 10, mục 2):

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)

SGA=$(aws ec2 create-security-group --group-name todo-alb-sg --description "HTTP from Internet to ALB" --vpc-id $VPC \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-alb-sg},{Key=Project,Value=aws-lab}]' --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SGA \
  --ip-permissions 'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0,Description=http from internet}]' \
  --query "SecurityGroupRules[].[FromPort,CidrIpv4]" --output text

SGP=$(aws ec2 create-security-group --group-name todo-app-sg --description "API port only from ALB" --vpc-id $VPC \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-app-sg},{Key=Project,Value=aws-lab}]' --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SGP \
  --ip-permissions "IpProtocol=tcp,FromPort=8000,ToPort=8000,UserIdGroupPairs=[{GroupId=$SGA,Description=from alb}]" \
  --query "SecurityGroupRules[].[FromPort,ReferencedGroupInfo.GroupId]" --output text
echo "$SGA $SGP"
```

```
80	0.0.0.0/0
8000	sg-099e7ad4f0e149118
sg-099e7ad4f0e149118 sg-0413a14d81daa4a34
```

Rule thứ hai nói: "cổng 8000 chỉ nhận từ những gì mang SG `sg-099e…`". ALB mang SG đó, nên chỉ ALB vào được máy. Sau này ALB có thêm node, đổi IP, rule vẫn đúng mà không phải sửa.

##### 2.2. Hai máy API trong subnet private

Dùng lại user data của Bài 13 (cài `app.py` thành service systemd, cổng 8000). Khác Bài 13 ở ba chỗ: máy nằm ở **subnet private**, **không có IP public**, và không cần IAM role vì bài này không vào máy.

```bash
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
PRIV_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-private-a --query "Subnets[0].SubnetId" --output text)
PRIV_B=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-private-b --query "Subnets[0].SubnetId" --output text)

for X in a b; do
  if [ $X = a ]; then SUB=$PRIV_A; else SUB=$PRIV_B; fi
  aws ec2 run-instances --image-id $AMI --instance-type t4g.micro --subnet-id $SUB --security-group-ids $SGP \
    --user-data file://userdata-v1.sh --metadata-options HttpTokens=required \
    --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-api-$X},{Key=Project,Value=aws-lab}]" \
    --query "Instances[0].[InstanceId,Placement.AvailabilityZone,PrivateIpAddress,PublicIpAddress]" --output text
done
```

```
i-03d4d3cf3e1e8bca2	ap-southeast-1a	10.0.10.162	None
i-088feff336c6cce25	ap-southeast-1b	10.0.11.55	None
```

`PublicIpAddress` là `None`: từ Internet không ai gọi thẳng được hai máy này. Subnet private không có NAT Gateway (Bài 9) nên máy cũng không ra Internet được; app chỉ dùng thư viện chuẩn của Python có sẵn trong AMI nên không cần cài gì thêm.

`userdata-v1.sh` là file `userdata.sh.tftpl` của Bài 13 đã thay sẵn nội dung `app.py` và `APP_VERSION=v1`.

#### 3. Target group

##### 3.1. Trên console

**EC2 → Target groups → Create target group**. Bước 1 hỏi target là gì:

![Choose a target type với bốn lựa chọn: Instances (đang chọn; hỗ trợ load balancing tới các instance trong một VPC, dùng được với Amazon EC2 Auto Scaling), IP addresses, Lambda function, Application Load Balancer; mỗi lựa chọn ghi loại load balancer phù hợp]({{ site.baseurl }}/assets/images/post_239/console-01-tg-type.jpg)

![Target group name todo-api-tg-console (19/32 ký tự), Protocol HTTP, Port 8000 (1-65535), IP address type: IPv4 (đang chọn) hoặc IPv6]({{ site.baseurl }}/assets/images/post_239/console-02-tg-name-port.jpg)

![VPC chọn vpc-03bee699b4f3f2d20 (todo-vpc) 10.0.0.0/16, nút Create VPC; Protocol version: HTTP1 (đang chọn, gửi request tới target bằng HTTP/1.1), HTTP2, gRPC]({{ site.baseurl }}/assets/images/post_239/console-03-tg-vpc-protocol.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Target type** | Target là gì: **Instances** (ID máy EC2), **IP addresses** (IP bất kỳ trong VPC hoặc on-premises), **Lambda function**, **Application Load Balancer** (chỉ cho NLB đứng trước ALB) | Instances | IP: container ECS chế độ `awsvpc` (Bài 39), máy ở trung tâm dữ liệu riêng. Lambda: Bài 41 |
| **Target group name** | Tên, tối đa 32 ký tự, duy nhất trong region | `todo-api-tg` | |
| **Protocol** | Giao thức từ ALB **tới target**. Không cần giống giao thức người dùng gọi vào | HTTP | HTTPS khi bắt buộc mã hoá cả đoạn trong VPC |
| **Port** | Cổng app nghe trên target | 8000 | |
| **IP address type** | Gửi tới IPv4 hay IPv6 của target | IPv4 | VPC và máy có IPv6 |
| **VPC** | VPC chứa target. Mặc định là **default VPC**, rất dễ chọn nhầm | `todo-vpc` | |
| **Protocol version** | HTTP/1.1, HTTP/2 hay gRPC giữa ALB và target | HTTP1 | gRPC: service gRPC. HTTP2: app hỗ trợ HTTP/2 |

##### 3.2. Health check

![Health checks: Health check protocol HTTP, Health check path /health; Advanced health check settings mở ra: Health check port chọn Traffic port (mặc định) hoặc Override; Healthy threshold 5 (2-10)]({{ site.baseurl }}/assets/images/post_239/console-04-health-check-1.jpg)

![Unhealthy threshold 2 (2-10), Timeout 5 seconds (2-120), Interval 30 seconds (5-300)]({{ site.baseurl }}/assets/images/post_239/console-05-health-check-2.jpg)

![Success codes 200 (có thể ghi nhiều giá trị như 200,202 hoặc khoảng 200-299); Target optimizer - optional: Off - Default (Use standard load balancing) hoặc On]({{ site.baseurl }}/assets/images/post_239/console-06-success-codes-optimizer.jpg)

| Ô | Nghĩa là gì | Mặc định | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|---|
| **Health check protocol / path** | ALB gửi request gì để hỏi sức khoẻ | HTTP, `/` | `/health` | Luôn dùng một đường dẫn riêng, nhẹ, không cần đăng nhập |
| **Health check port** | Cổng để hỏi. *Traffic port* = cổng của target | Traffic port | Traffic port | App có cổng quản trị riêng |
| **Healthy threshold** | Bao nhiêu lần **đạt liên tiếp** thì coi là healthy | 5 | **2** | Tăng nếu app hay "lúc được lúc không" khi mới khởi động |
| **Unhealthy threshold** | Bao nhiêu lần **trượt liên tiếp** thì coi là unhealthy | 2 | 2 | |
| **Timeout** | Chờ trả lời bao lâu | 5 giây | 5 | Phải nhỏ hơn interval |
| **Interval** | Bao lâu hỏi một lần | 30 giây | **10** | 10 giây cho phát hiện nhanh; 30 cho đỡ tải |
| **Success codes** | Mã HTTP nào tính là đạt | 200 | 200 | `200-399` nếu `/health` có redirect |
| **Target optimizer** | Giới hạn số request đồng thời trên mỗi target, cần cài agent riêng trên target | Off | Off | Tải nặng như suy luận AI, mỗi máy chỉ chịu vài request một lúc |

Với cấu hình lab, một máy mới cần khoảng **2 × 10 = 20 giây** để thành *healthy*; một máy hỏng bị loại sau khoảng **2 × 10 = 20 giây**. Với mặc định của console thì là 150 giây và 60 giây.

Một `/health` tốt chỉ trả lời "process này còn phục vụ được không". Đừng để nó gọi database: database chậm một lúc là **mọi** máy cùng trượt health check cùng lúc (xem mục 5.3 để biết ALB làm gì khi đó).

##### 3.3. Đăng ký target

Bước 2 của form: chọn máy, nhập cổng, bấm **Include as pending below**:

![Register targets: hai máy i-088feff336c6cce25 todo-api-b và i-03d4d3cf3e1e8bca2 todo-api-a đang Running đã được chọn; Ports for the selected instances 8000; Review targets: Targets (2) với cột Instance ID, Name, Port 8000, State Running, Security groups todo-app-sg, Zone; 2 pending; nút Cancel, Previous, Next]({{ site.baseurl }}/assets/images/post_239/console-07-register-targets.jpg)

Bước 3 là xem lại rồi **Create target group**. Bài này bấm **Cancel** và tạo bằng CLI để có log.

##### 3.4. Bằng CLI

```bash
aws elbv2 create-target-group --name todo-api-tg --protocol HTTP --port 8000 --vpc-id $VPC --target-type instance \
  --health-check-path /health --health-check-interval-seconds 10 --healthy-threshold-count 2 --unhealthy-threshold-count 2 \
  --tags Key=Project,Value=aws-lab
TG=$(aws elbv2 describe-target-groups --names todo-api-tg --query "TargetGroups[0].TargetGroupArn" --output text)
```

<details markdown="1">
<summary>Kết quả</summary>

```json
{
    "TargetGroups": [
        {
            "TargetGroupArn": "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tg/9b815471e9befb31",
            "TargetGroupName": "todo-api-tg",
            "Protocol": "HTTP",
            "Port": 8000,
            "VpcId": "vpc-03bee699b4f3f2d20",
            "HealthCheckProtocol": "HTTP",
            "HealthCheckPort": "traffic-port",
            "HealthCheckEnabled": true,
            "HealthCheckIntervalSeconds": 10,
            "HealthCheckTimeoutSeconds": 5,
            "HealthyThresholdCount": 2,
            "UnhealthyThresholdCount": 2,
            "HealthCheckPath": "/health",
            "Matcher": {
                "HttpCode": "200"
            },
            "TargetType": "instance",
            "ProtocolVersion": "HTTP1",
            "IpAddressType": "ipv4"
        }
    ]
}
```
</details>

Đăng ký hai máy rồi xem sức khoẻ:

```bash
IA=i-03d4d3cf3e1e8bca2; IB=i-088feff336c6cce25
aws elbv2 register-targets --target-group-arn $TG --targets Id=$IA Id=$IB
aws elbv2 describe-target-health --target-group-arn $TG \
  --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State,TargetHealth.Reason]" --output table
```

```
------------------------------------------------------
|                DescribeTargetHealth                |
+----------------------+---------+-------------------+
|  i-088feff336c6cce25 |  unused |  Target.NotInUse  |
|  i-03d4d3cf3e1e8bca2 |  unused |  Target.NotInUse  |
+----------------------+---------+-------------------+
```

`unused` vì **chưa có load balancer nào dùng target group này**. Health check chỉ chạy khi target group được gắn vào một listener.

#### 4. Application Load Balancer

##### 4.1. Trên console

**EC2 → Load balancers → Create load balancer → Application Load Balancer**:

![Basic configuration: Load balancer name todo-alb-console (16/32); Scheme: Internet-facing (đang chọn; phục vụ traffic từ Internet, có IP public, DNS trả về IP public, cần subnet public) hoặc Internal (traffic nội bộ, IP private); Load balancer IP address type: IPv4 (đang chọn), Dualstack, Dualstack without public IPv4]({{ site.baseurl }}/assets/images/post_239/console-08-alb-basic.jpg)

![Network mapping: VPC vpc-03bee699b4f3f2d20 (todo-vpc); Availability Zones and subnets: chọn ít nhất hai AZ; ap-southeast-1a với subnet-09f1a44ab8d51536c (todo-public-a) 10.0.0.0/24, ap-southeast-1b với subnet-07b1cf9811eb17ed2 (todo-public-b) 10.0.1.0/24, cả hai ghi Route table: IGW (✓); ghi chú cần ít nhất 8 IP trống trong subnet để load balancer scale]({{ site.baseurl }}/assets/images/post_239/console-09-alb-network-mapping.jpg)

![Security groups: todo-alb-sg (sg-099e7ad4f0e149118) đã chọn thay cho default; Listeners and routing: Listener HTTP:80, Protocol HTTP, Port 80; Default action, Routing action: Forward to target groups (đang chọn), Redirect to URL, Return fixed response]({{ site.baseurl }}/assets/images/post_239/console-10-alb-sg-listener.jpg)

![Forward to target group: Target group chọn trong danh sách, Weight 1, Percent 100%; Add target group (thêm được tối đa 4 target group nữa); Target group stickiness]({{ site.baseurl }}/assets/images/post_239/console-11-alb-default-action.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Load balancer name** | Tên, cũng là phần đầu của tên DNS. **Không đổi được** sau khi tạo | `todo-alb` | |
| **Scheme** | **Internet-facing**: có IP public, nằm ở subnet public. **Internal**: chỉ có IP private, gọi được từ trong VPC (hoặc qua VPN, peering). **Không đổi được** sau khi tạo | Internet-facing | Internal cho tầng phía sau, ví dụ web gọi API nội bộ |
| **IP address type** | IPv4, Dualstack (thêm IPv6), Dualstack without public IPv4 | IPv4 | Dualstack khi cần phục vụ IPv6 |
| **VPC** | VPC chứa ALB, cũng phải là VPC của target (trừ target IP ngoài VPC) | `todo-vpc` | |
| **Availability Zones and subnets** | Mỗi AZ chọn **một subnet**. Bắt buộc **ít nhất hai AZ**. ALB đặt một node ở mỗi subnet | `todo-public-a`, `todo-public-b` | Chọn đủ mọi AZ có target. Subnet phải còn ít nhất 8 IP trống |
| **Security groups** | SG gắn vào các node của ALB. Mặc định là SG `default` của VPC, nên bỏ đi | `todo-alb-sg` | |
| **Listener: Protocol / Port** | ALB nghe gì | HTTP:80 | HTTPS:443 khi có chứng chỉ (Bài 22) |
| **Default action** | Làm gì với request không khớp rule nào: **Forward** tới target group, **Redirect** tới URL khác, **Return fixed response** (trả nội dung cố định) | Forward tới `todo-api-tg` | Chuyển hướng HTTP sang HTTPS ở Bài 22 |
| **Weight** | Khi forward tới nhiều target group: chia theo tỉ lệ | Một group, 100% | Chia v1/v2 ở Bài 17 |
| **Target group stickiness** | Giữ một người dùng ở cùng một target group | Tắt | Bài 17 |

Phía dưới form còn phần **Tags**, **Optimize with service integrations** (gắn CloudFront, WAF, Global Accelerator) và **Summary**. Bài này để trống, bấm **Cancel**, tạo bằng CLI.

##### 4.2. Bằng CLI

```bash
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
PUB_B=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-b --query "Subnets[0].SubnetId" --output text)
aws elbv2 create-load-balancer --name todo-alb --type application --scheme internet-facing \
  --subnets $PUB_A $PUB_B --security-groups $SGA --tags Key=Project,Value=aws-lab
```

<details markdown="1">
<summary>Kết quả</summary>

```json
{
    "LoadBalancers": [
        {
            "LoadBalancerArn": "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-alb/e8ea4e61155342eb",
            "DNSName": "todo-alb-1557218528.ap-southeast-1.elb.amazonaws.com",
            "CanonicalHostedZoneId": "Z1LMS91P8CMLE5",
            "CreatedTime": "2026-12-09T06:44:50.793000+00:00",
            "LoadBalancerName": "todo-alb",
            "Scheme": "internet-facing",
            "VpcId": "vpc-03bee699b4f3f2d20",
            "State": {
                "Code": "provisioning"
            },
            "Type": "application",
            "AvailabilityZones": [
                {
                    "ZoneName": "ap-southeast-1a",
                    "SubnetId": "subnet-09f1a44ab8d51536c",
                    "LoadBalancerAddresses": []
                },
                {
                    "ZoneName": "ap-southeast-1b",
                    "SubnetId": "subnet-07b1cf9811eb17ed2",
                    "LoadBalancerAddresses": []
                }
            ],
            "SecurityGroups": [
                "sg-099e7ad4f0e149118"
            ],
            "IpAddressType": "ipv4"
        }
    ]
}
```
</details>

Hai thứ cần để ý trong kết quả:

- `State: provisioning`: ALB chưa dùng được ngay. Lần này mất khoảng **1 phút 45 giây** để thành `active`.
- `CanonicalHostedZoneId`: Route 53 dùng giá trị này khi tạo bản ghi **alias** trỏ tên miền của bạn vào ALB (Bài 20).

ALB chưa nghe cổng nào. Thêm listener HTTP:80 forward tới target group:

```bash
ALB=$(aws elbv2 describe-load-balancers --names todo-alb --query "LoadBalancers[0].LoadBalancerArn" --output text)
aws elbv2 create-listener --load-balancer-arn $ALB --protocol HTTP --port 80 \
  --default-actions Type=forward,TargetGroupArn=$TG --tags Key=Project,Value=aws-lab
```

<details markdown="1">
<summary>Kết quả</summary>

```json
{
    "Listeners": [
        {
            "ListenerArn": "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-alb/e8ea4e61155342eb/a7f4ec82b8574190",
            "LoadBalancerArn": "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-alb/e8ea4e61155342eb",
            "Port": 80,
            "Protocol": "HTTP",
            "DefaultActions": [
                {
                    "Type": "forward",
                    "TargetGroupArn": "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tg/9b815471e9befb31",
                    "ForwardConfig": {
                        "TargetGroups": [
                            {
                                "TargetGroupArn": "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tg/9b815471e9befb31",
                                "Weight": 1
                            }
                        ],
                        "TargetGroupStickinessConfig": {
                            "Enabled": false
                        }
                    }
                }
            ]
        }
    ]
}
```
</details>

Viết `Type=forward,TargetGroupArn=...` thì AWS tự đổi thành dạng `ForwardConfig` có `Weight: 1`: một forward tới một group thực chất là chia 100% cho group đó.

Ngay sau khi có listener, target chuyển sang `initial`:

```
------------------------------------------------------------------
|                      DescribeTargetHealth                      |
+----------------------+----------+------------------------------+
|  i-088feff336c6cce25 |  initial |  Elb.RegistrationInProgress  |
|  i-03d4d3cf3e1e8bca2 |  initial |  Elb.RegistrationInProgress  |
+----------------------+----------+------------------------------+
```

Chờ ALB và target sẵn sàng, rồi gọi thử:

```bash
aws elbv2 wait load-balancer-available --load-balancer-arns $ALB
aws elbv2 wait target-in-service --target-group-arn $TG
DNS=$(aws elbv2 describe-load-balancers --names todo-alb --query "LoadBalancers[0].DNSName" --output text)
dig +short $DNS
curl -s http://$DNS/api/info; echo
for i in $(seq 1 10); do curl -s http://$DNS/api/info | jq -r .host; done | sort | uniq -c
```

```
54.151.x.x
54.255.x.x
{"version": "v1", "host": "ip-10-0-11-55.ap-southeast-1.compute.internal"}
   5 ip-10-0-10-162.ap-southeast-1.compute.internal
   5 ip-10-0-11-55.ap-southeast-1.compute.internal
```

- `dig` trả về **hai IP**: hai node của ALB ở hai AZ. Các IP này **có thể đổi** bất cứ lúc nào khi ALB scale, nên luôn dùng **tên DNS**, đừng ghi IP vào đâu cả. Cần IP cố định thì dùng NLB (Bài 17).
- Hai IP public này cũng hiện trong `aws ec2 describe-addresses`, dưới dạng Elastic IP do dịch vụ quản lý (`ServiceManaged: alb`). Bạn không tự gắn hay trả được chúng, nhưng vẫn trả phí IPv4 như mục 1.1.
- 10 request chia đều **5/5** cho hai máy. Thuật toán mặc định là **round robin**: lần lượt từng target.
- Ta gọi tới máy ở subnet private mà máy đó không hề có IP public.

##### 4.3. Xem trên console

Target group sau khi có ALB:

![Trang target group todo-api-tg: Details với ARN (phần account đã che), Target type Instance, Protocol : Port HTTP: 8000, Protocol version HTTP1, VPC vpc-03bee699b4f3f2d20, IP address type IPv4, Load balancer todo-alb; bảng đếm: 2 Total targets, 2 Healthy, 0 Unhealthy, 0 Unused, 0 Initial, 0 Draining, 0 Anomalous]({{ site.baseurl }}/assets/images/post_239/console-12-tg-healthy.jpg)

![Tab Targets: Registered targets (2), Anomaly mitigation: Not applicable; ghi chú anomaly detection tự áp dụng cho target group HTTP/HTTPS có ít nhất 3 target khoẻ; bảng i-03d4d3cf3e1e8bca2 todo-api-a cổng 8000 ap-southeast-1a Healthy, i-088feff336c6cce25 todo-api-b cổng 8000 ap-southeast-1b Healthy]({{ site.baseurl }}/assets/images/post_239/console-13-tg-targets.jpg)

Trang ALB:

![Trang todo-alb: Details: Load balancer type Application, Status Active, Scheme Internet-facing, Hosted zone Z1LMS91P8CMLE5, VPC vpc-03bee699b4f3f2d20, Availability Zones subnet-09f1a44ab8d51536c ap-southeast-1a (apse1-az1) và subnet-07b1cf9811eb17ed2 ap-southeast-1b (apse1-az2), Load balancer IP address type IPv4, Date created December 9, 2026; Load balancer ARN (phần account đã che); DNS name todo-alb-1557218528.ap-southeast-1.elb.amazonaws.com (A Record)]({{ site.baseurl }}/assets/images/post_239/console-14-alb-details.jpg)

![Tab Listeners and rules: Listeners and rules (1), một listener HTTP:80, Default action: Forward to target group todo-api-tg: 1 (100%), Target group stickiness: Off, Rules: 1 rule]({{ site.baseurl }}/assets/images/post_239/console-15-alb-listeners.jpg)

Tab **Resource map** vẽ đúng chuỗi ở mục 1.2, rất tiện khi cần tìm xem request đi đâu:

![Resource map của todo-alb: Listeners (1) HTTP:80, 1 rule → Rules (1): Priority default, Forward to target group, Conditions (If): If no other rule applies → Target groups (1): Instance, HTTP todo-api-tg, 2 targets, 2 khoẻ → Targets (2): i-03d4d3cf3e1e8bca2 Healthy, i-088feff336c6cce25 Healthy]({{ site.baseurl }}/assets/images/post_239/console-16-alb-resource-map.jpg)

Nút **Unhealthy target map** bên cạnh chỉ hiện những target đang unhealthy, kèm lý do.

##### 4.4. Hai máy, hai dữ liệu

Thêm một todo qua ALB, rồi đọc lại vài lần:

```bash
U=http://$DNS
curl -s -X POST $U/api/todos -H 'Content-Type: application/json' -d '{"title":"hoc ALB"}'; echo
for i in 1 2 3 4; do curl -s $U/api/todos; echo; done
```

```
{"id": 1, "title": "hoc ALB", "created_at": 1796798806}
[]
[{"id": 1, "title": "hoc ALB", "created_at": 1796798806}]
[]
[]
```

Lúc có, lúc không. App lưu todo vào file `/var/lib/todo/todos.json` **trên máy**, nên mỗi máy có một bản riêng. Khi có load balancer, **mỗi request có thể rơi vào một máy khác**, nên app phải **stateless**: không giữ dữ liệu hay session trên máy. Dữ liệu đưa vào database (RDS ở Bài 28, DynamoDB ở Bài 32), session đưa vào ElastiCache (Bài 31). *Sticky session* (Bài 17) chỉ là cách chữa tạm.

##### 4.5. Vài thuộc tính mặc định đáng biết

```bash
aws elbv2 describe-load-balancer-attributes --load-balancer-arn $ALB --output table
aws elbv2 describe-target-group-attributes --target-group-arn $TG --output table
```

<details markdown="1">
<summary>Kết quả (rút gọn; phần ALB chạy trên ALB của mục 6, cùng giá trị mặc định)</summary>

```
|  access_logs.s3.enabled                           |  false  |
|  idle_timeout.timeout_seconds                     |  60     |
|  deletion_protection.enabled                      |  false  |
|  routing.http2.enabled                            |  true   |
|  routing.http.drop_invalid_header_fields.enabled  |  false  |
|  routing.http.xff_header_processing.mode          |  append |
|  load_balancing.cross_zone.enabled                |  true   |
|  connection_logs.s3.enabled                       |  false  |
```

```
|  deregistration_delay.timeout_seconds        |  300                              |
|  stickiness.type                             |  lb_cookie                        |
|  stickiness.lb_cookie.duration_seconds       |  86400                            |
|  slow_start.duration_seconds                 |  0                                |
|  stickiness.app_cookie.duration_seconds      |  86400                            |
|  load_balancing.algorithm.type               |  round_robin                      |
|  load_balancing.cross_zone.enabled           |  use_load_balancer_configuration  |
|  stickiness.enabled                          |  false                            |
|  stickiness.app_cookie.cookie_name           |                                   |
|  load_balancing.algorithm.anomaly_mitigation |  off                              |
```
</details>

| Thuộc tính | Mặc định | Nghĩa là gì | Khi nào nên đổi |
|---|---|---|---|
| `idle_timeout.timeout_seconds` (ALB) | 60 | Kết nối không có dữ liệu quá 60 giây thì ALB cắt | Request chạy lâu (upload, báo cáo): tăng lên. Keep-alive của app nên **dài hơn** con số này |
| `routing.http.xff_header_processing.mode` (ALB) | append | ALB **thêm IP người gọi** vào header `X-Forwarded-For`. App thấy IP nguồn là IP private của ALB node; IP thật của người dùng nằm trong header này | Ít khi đổi. Nhớ đọc header này khi ghi log hay giới hạn theo IP |
| `access_logs.s3.enabled` (ALB) | false | Ghi log từng request ra S3 | Bật ở production. Cần bucket S3 (Bài 23) |
| `deletion_protection.enabled` (ALB) | false | Chặn xoá nhầm | Bật ở production |
| `load_balancing.cross_zone.enabled` (ALB) | true | Node ở AZ a cũng gửi được cho target ở AZ b. Với ALB luôn bật ở mức load balancer | Bài 17 |
| `deregistration_delay.timeout_seconds` (TG) | 300 | Thời gian chờ request đang chạy xong khi rút target | Mục 5.2 |
| `slow_start.duration_seconds` (TG) | 0 | Target mới được tăng traffic dần trong N giây thay vì nhận đủ phần ngay | App cần "làm nóng" cache, JIT |
| `load_balancing.algorithm.type` (TG) | round_robin | Cách chọn target | `least_outstanding_requests` khi các request nặng nhẹ rất khác nhau |

#### 5. Làm hỏng thử

##### 5.1. Tắt một máy đột ngột

Stop máy `todo-api-a`, đồng thời gọi ALB mỗi 3 giây và theo dõi trạng thái của máy đó trong target group:


```bash
aws ec2 stop-instances --instance-ids $IA
start=$(date +%s)
while [ $(( $(date +%s) - start )) -lt 100 ]; do
  r=$(curl -s -m 5 -w ' %{http_code}' $U/api/info | sed 's/.*"host": "\(ip-[0-9-]*\)[^ ]* /\1 /')
  h=$(aws elbv2 describe-target-health --target-group-arn $TG --targets Id=$IA \
      --query 'TargetHealthDescriptions[0].[TargetHealth.State,TargetHealth.Reason]' --output text)
  echo "$(date -u +%H:%M:%S)  curl: $r   | $IA: $h"
  sleep 3
done
```

Kết quả (trang lỗi HTML của ALB rút gọn thành một dòng):

```
i-03d4d3cf3e1e8bca2	stopping
06:46:55  curl: ip-10-0-10-162 200   | i-03d4d3cf3e1e8bca2: healthy	None
06:46:58  curl: ip-10-0-11-55 200    | i-03d4d3cf3e1e8bca2: healthy	None
06:47:02  curl: 502 Bad Gateway      | i-03d4d3cf3e1e8bca2: healthy	None
06:47:05  curl: ip-10-0-11-55 200    | i-03d4d3cf3e1e8bca2: healthy	None
06:47:09  curl: ip-10-0-11-55 200    | i-03d4d3cf3e1e8bca2: unused	Target.InvalidState
06:47:12  curl: 000 (hết 5 giây)     | i-03d4d3cf3e1e8bca2: unused	Target.InvalidState
06:47:21  curl: ip-10-0-11-55 200    | i-03d4d3cf3e1e8bca2: unused	Target.InvalidState
06:47:25  curl: ip-10-0-11-55 200    | i-03d4d3cf3e1e8bca2: unused	Target.InvalidState
... (tới 06:48:32 mọi request đều 200 từ ip-10-0-11-55)
```

Diễn biến:

- **06:47:02, lỗi 502**: app trên máy a đã tắt nhưng ALB chưa biết, vẫn gửi request tới. Máy từ chối kết nối, ALB trả **502 Bad Gateway** cho người dùng.
- **06:47:09**: máy chuyển trạng thái `stopping`, ALB đánh dấu target là `unused` với lý do `Target.InvalidState` và ngừng gửi tới máy đó.
- **06:47:12, treo 5 giây**: vẫn còn một request rơi vào máy a. Có thể do các node của ALB không cập nhật cùng lúc.
- Từ đó về sau: mọi request đi máy b, **không lỗi**.

Vậy ALB giúp hệ thống **tự hồi phục** sau vài giây, nhưng tắt máy đột ngột vẫn làm vài request lỗi. Muốn rút máy mà không lỗi request nào thì làm như mục sau.

Start lại máy a: khoảng **45 giây** sau nó `healthy` trở lại (máy boot, app chạy, rồi đạt 2 lần health check).

##### 5.2. Rút máy đúng cách: deregister rồi chờ draining

Khi cần bảo trì hoặc thay máy, **gỡ máy khỏi target group trước**. ALB ngừng gửi request mới tới máy đó, nhưng **chờ các request đang chạy xong**, tối đa `deregistration_delay` giây. Trạng thái trong lúc chờ là `draining`.

Mặc định 300 giây; với API trả lời trong vài trăm mili giây thì 30 giây là đủ:

```bash
aws elbv2 modify-target-group-attributes --target-group-arn $TG \
  --attributes Key=deregistration_delay.timeout_seconds,Value=30
aws elbv2 deregister-targets --target-group-arn $TG --targets Id=$IB
# rồi chạy lại vòng lặp như mục 5.1, xem máy b
```

```
deregistration_delay.timeout_seconds	30
06:49:36  curl: ip-10-0-11-55 200    | i-088feff336c6cce25: draining	Target.DeregistrationInProgress
06:49:39  curl: ip-10-0-10-162 200   | i-088feff336c6cce25: draining	Target.DeregistrationInProgress
06:49:43  curl: ip-10-0-10-162 200   | i-088feff336c6cce25: draining	Target.DeregistrationInProgress
...
06:50:04  curl: ip-10-0-10-162 200   | i-088feff336c6cce25: draining	Target.DeregistrationInProgress
06:50:08  curl: ip-10-0-10-162 200   | i-088feff336c6cce25: unused	Target.NotRegistered
06:50:11  curl: ip-10-0-10-162 200   | i-088feff336c6cce25: unused	Target.NotRegistered
```

**Không có request nào lỗi.** Khoảng 30 giây ở `draining`, rồi `unused` với lý do `Target.NotRegistered`. Lúc đó mới an toàn để stop hay terminate máy. Auto Scaling Group (Bài 18) làm đúng trình tự này mỗi khi bỏ một máy.

Đăng ký lại máy b:

```bash
aws elbv2 register-targets --target-group-arn $TG --targets Id=$IB
```

##### 5.3. Health check sai: mọi máy đều "unhealthy"

Đổi đường dẫn health check sang một đường không tồn tại, giống như lúc deploy bản mới mà quên route `/health`:

```bash
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /healthz
# chờ khoảng 40 giây
aws elbv2 describe-target-health --target-group-arn $TG \
  --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State,TargetHealth.Reason,TargetHealth.Description]" --output table
for i in $(seq 1 6); do curl -s -w ' %{http_code}\n' $U/api/info; done
```

```
---------------------------------------------------------------------------------------------------------------------
|                                               DescribeTargetHealth                                                |
+---------------------+------------+-------------------------------+------------------------------------------------+
|  i-088feff336c6cce25|  unhealthy |  Target.ResponseCodeMismatch  |  Health checks failed with these codes: [404]  |
|  i-03d4d3cf3e1e8bca2|  unhealthy |  Target.ResponseCodeMismatch  |  Health checks failed with these codes: [404]  |
+---------------------+------------+-------------------------------+------------------------------------------------+
{"version": "v1", "host": "ip-10-0-11-55.ap-southeast-1.compute.internal"} 200
{"version": "v1", "host": "ip-10-0-10-162.ap-southeast-1.compute.internal"} 200
{"version": "v1", "host": "ip-10-0-11-55.ap-southeast-1.compute.internal"} 200
{"version": "v1", "host": "ip-10-0-10-162.ap-southeast-1.compute.internal"} 200
{"version": "v1", "host": "ip-10-0-11-55.ap-southeast-1.compute.internal"} 200
{"version": "v1", "host": "ip-10-0-10-162.ap-southeast-1.compute.internal"} 200
```

Hai điều:

1. Lý do ghi rất rõ: `ResponseCodeMismatch`, mã nhận được là **404**. Khi target unhealthy, hãy đọc cột này trước tiên.
2. Cả hai máy đều `unhealthy` nhưng **request vẫn được phục vụ**. Khi **mọi** target trong group đều unhealthy, ALB chuyển sang **fail open**: gửi request cho tất cả, vì như vậy vẫn tốt hơn là không gửi cho ai. Đây là lý do `/health` không nên phụ thuộc database: database có sự cố thì mọi máy cùng trượt health check, ALB rơi vào fail open, và việc lọc bỏ máy hỏng mất tác dụng.

Sửa lại:

```bash
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /health
```

##### 5.4. Target group rỗng: 503

Ngược lại với fail open, nếu target group **không còn target nào đăng ký**, ALB trả 503. Thử trên stack Terraform ở mục 6 (gỡ cả hai máy, gọi, rồi đăng ký lại):

```
<html>
<head><title>503 Service Temporarily Unavailable</title></head>
<body>
<center><h1>503 Service Temporarily Unavailable</h1></center>
</body>
</html>
 503
```

##### 5.5. Các trạng thái của target

| Trạng thái | Nghĩa là gì | Gặp trong bài |
|---|---|---|
| `initial` | Vừa đăng ký, đang chờ đủ số lần health check đạt | Mục 4.2 |
| `healthy` | Đang nhận request | |
| `unhealthy` | Trượt health check, không nhận request (trừ khi mọi target đều unhealthy) | Mục 5.3 |
| `unused` | Không nhận request vì lý do khác: target group chưa gắn listener (`NotInUse`), máy đang stop (`InvalidState`), đã gỡ (`NotRegistered`) | Mục 3.4, 5.1, 5.2 |
| `draining` | Đang gỡ, chờ request cũ chạy xong | Mục 5.2 |
| `unavailable` | Health check đang tắt | |

Mã lỗi ALB tự trả cho người dùng (không phải app trả):

| Mã | Khi nào | Gặp trong bài |
|---|---|---|
| **502** Bad Gateway | Target từ chối hoặc đóng kết nối, trả về thứ ALB không đọc được | Mục 5.1 |
| **503** Service Unavailable | Target group không có target nào đăng ký | Mục 5.4 |
| **504** Gateway Timeout | Target không trả lời trong thời gian idle timeout | |

#### 6. Làm bằng Terraform

Stack `infra/alb` dựng lại toàn bộ: hai SG, hai máy, target group, ALB, listener. `versions.tf`, `providers.tf` giống Bài 14; `userdata.sh.tftpl` chép từ Bài 13.

`variables.tf`:

```hcl
variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "aws_profile" {
  type    = string
  default = "admin"
}

variable "app_version" {
  description = "Giá trị APP_VERSION ghi vào /etc/todo-api.env"
  type        = string
  default     = "v1"
}
```

`data.tf`: mỗi AZ một cặp subnet, dùng `for_each` để không viết lặp:

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

# Hai AZ, mỗi AZ một cặp subnet public (cho ALB) và private (cho máy chạy API)
locals {
  azs = {
    a = { public = "todo-public-a", private = "todo-private-a" }
    b = { public = "todo-public-b", private = "todo-private-b" }
  }
}

data "aws_subnet" "public" {
  for_each = local.azs
  vpc_id   = data.aws_vpc.main.id
  tags     = { Name = each.value.public }
}

data "aws_subnet" "private" {
  for_each = local.azs
  vpc_id   = data.aws_vpc.main.id
  tags     = { Name = each.value.private }
}

data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}
```

`security.tf`: chặt hơn bản CLI một chút: ALB chỉ được **đi ra** cổng 8000 tới SG của app, thay vì đi ra mọi nơi:

```hcl
# SG của ALB: nhận HTTP 80 từ Internet
resource "aws_security_group" "alb" {
  name        = "todo-alb-tf-sg"
  description = "ALB: HTTP 80 from anywhere"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-alb-tf-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "alb_http" {
  security_group_id = aws_security_group.alb.id
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

# ALB chỉ cần đi tới máy app ở cổng 8000
resource "aws_vpc_security_group_egress_rule" "alb_to_app" {
  security_group_id            = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = 8000
  to_port                      = 8000
  referenced_security_group_id = aws_security_group.app.id
}

# SG của máy app: chỉ nhận cổng 8000 từ SG của ALB, không mở gì ra Internet
resource "aws_security_group" "app" {
  name        = "todo-app-tf-sg"
  description = "todo API: port 8000 only from the ALB"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-app-tf-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "app_from_alb" {
  security_group_id            = aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = 8000
  to_port                      = 8000
  referenced_security_group_id = aws_security_group.alb.id
}

resource "aws_vpc_security_group_egress_rule" "app_all" {
  security_group_id = aws_security_group.app.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
```

`main.tf`:

```hcl
# Hai máy API, mỗi AZ một máy, nằm trong subnet private, không có IP public
resource "aws_instance" "api" {
  for_each = local.azs

  ami                         = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type               = "t4g.micro"
  subnet_id                   = data.aws_subnet.private[each.key].id
  vpc_security_group_ids      = [aws_security_group.app.id]
  associate_public_ip_address = false

  user_data = templatefile("${path.module}/userdata.sh.tftpl", {
    app_py      = file("${path.module}/../../api/app.py")
    app_version = var.app_version
  })
  user_data_replace_on_change = true

  metadata_options {
    http_tokens = "required"
  }

  tags = { Name = "todo-api-tf-${each.key}" }
}

resource "aws_lb_target_group" "api" {
  name     = "todo-api-tf-tg"
  port     = 8000
  protocol = "HTTP"
  vpc_id   = data.aws_vpc.main.id

  # Lab: rút ngắn để thấy kết quả nhanh. Mặc định là 300 giây.
  deregistration_delay = 30

  health_check {
    path                = "/health"
    matcher             = "200"
    interval            = 10
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

resource "aws_lb_target_group_attachment" "api" {
  for_each         = aws_instance.api
  target_group_arn = aws_lb_target_group.api.arn
  target_id        = each.value.id
  port             = 8000
}

resource "aws_lb" "api" {
  name               = "todo-alb-tf"
  load_balancer_type = "application"
  internal           = false
  subnets            = [for s in data.aws_subnet.public : s.id]
  security_groups    = [aws_security_group.alb.id]

  # Lab nên để false cho dễ xoá. Production nên bật.
  enable_deletion_protection = false
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
```

`outputs.tf`:

```hcl
output "alb_dns_name" { value = aws_lb.api.dns_name }
output "api_url" { value = "http://${aws_lb.api.dns_name}" }
output "target_group_arn" { value = aws_lb_target_group.api.arn }
output "instance_ids" { value = { for k, i in aws_instance.api : k => i.id } }
```

| Resource / tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `aws_instance.for_each = local.azs` | Một máy cho mỗi AZ trong map | a, b | Số máy thay đổi theo tải thì dùng Auto Scaling Group (Bài 18) thay cho `aws_instance` |
| `associate_public_ip_address` | Máy có IP public không | `false` | |
| `aws_lb_target_group.deregistration_delay` | Mục 5.2 | 30 | Request dài (upload, export) thì để lớn hơn thời gian request dài nhất |
| `health_check { ... }` | Mục 3.2 | `/health`, 10 giây, 2/2 | |
| `aws_lb_target_group_attachment` | Đăng ký **một** target vào group | Mỗi máy một attachment | Với ASG thì không cần: ASG tự đăng ký |
| `aws_lb.internal` | `false` = internet-facing | `false` | `true` cho ALB nội bộ |
| `aws_lb.subnets` | Subnet cho các node, ít nhất hai AZ | Hai subnet public | |
| `enable_deletion_protection` | Chặn xoá | `false` | `true` ở production |
| `aws_lb_listener.default_action` | Mục 4.1 | forward | |

Chạy:

```bash
cd infra/alb
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Kết quả apply (rút gọn)</summary>

```
Plan: 13 to add, 0 to change, 0 to destroy.

aws_lb_target_group.api: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tf-tg/003e6e8c523b3932]
aws_security_group.app: Creation complete after 2s [id=sg-02130407eb35c1de3]
aws_security_group.alb: Creation complete after 2s [id=sg-0d8b04244c90e151d]
aws_vpc_security_group_egress_rule.app_all: Creation complete after 0s [id=sgr-0e5740eaded1ee96d]
aws_vpc_security_group_ingress_rule.alb_http: Creation complete after 1s [id=sgr-0e1a2093d0c55f296]
aws_vpc_security_group_ingress_rule.app_from_alb: Creation complete after 1s [id=sgr-0127a72cae18c5759]
aws_vpc_security_group_egress_rule.alb_to_app: Creation complete after 1s [id=sgr-01c3d8bf1d059ca4a]
aws_instance.api["b"]: Creation complete after 13s [id=i-0472dc28e989ead40]
aws_instance.api["a"]: Creation complete after 13s [id=i-0bdeb016b46c7563a]
aws_lb_target_group_attachment.api["b"]: Creation complete after 0s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tf-tg/003e6e8c523b3932,i-0472dc28e989ead40,8000]
aws_lb_target_group_attachment.api["a"]: Creation complete after 0s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tf-tg/003e6e8c523b3932,i-0bdeb016b46c7563a,8000]
aws_lb.api: Creation complete after 2m12s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-alb-tf/75210628f960d7a7]
aws_lb_listener.http: Creation complete after 0s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339]
Apply complete! Resources: 13 added, 0 changed, 0 destroyed.

Outputs:

alb_dns_name = "todo-alb-tf-1532211254.ap-southeast-1.elb.amazonaws.com"
api_url = "http://todo-alb-tf-1532211254.ap-southeast-1.elb.amazonaws.com"
instance_ids = {
  "a" = "i-0bdeb016b46c7563a"
  "b" = "i-0472dc28e989ead40"
}
target_group_arn = "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tf-tg/003e6e8c523b3932"
```
</details>

Terraform tự xếp thứ tự: target group và SG trước, máy, rồi ALB (mất **2 phút 12 giây**, phần lâu nhất), cuối cùng là listener. Thử:

```bash
U=$(terraform output -raw api_url)
for i in $(seq 1 10); do curl -s $U/api/info; echo; done | sort | uniq -c
aws elbv2 describe-target-health --target-group-arn $(terraform output -raw target_group_arn) \
  --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output text
```

```
   5 {"version": "v1", "host": "ip-10-0-10-54.ap-southeast-1.compute.internal"}
   5 {"version": "v1", "host": "ip-10-0-11-243.ap-southeast-1.compute.internal"}
i-0bdeb016b46c7563a	healthy
i-0472dc28e989ead40	healthy
```

Bài 17 dùng tiếp stack này.

#### 7. Kiểm tra: ALB có đứng đúng chỗ và làm đúng việc

##### 7.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Máy không có IP public | `aws ec2 describe-instances --filters Name=tag:Name,Values=todo-api-tf-* --query "Reservations[].Instances[].PublicIpAddress"` | Rỗng |
| SG của máy chỉ mở cho SG của ALB | `aws ec2 describe-security-group-rules --filters Name=group-id,Values=<sg app> --query "SecurityGroupRules[?!IsEgress].[FromPort,CidrIpv4,ReferencedGroupInfo.GroupId]"` | Một dòng: `8000 None sg-<của ALB>` |
| ALB ở subnet public, đủ hai AZ | `aws elbv2 describe-load-balancers --names todo-alb-tf --query "LoadBalancers[0].AvailabilityZones[].[ZoneName,SubnetId]"` | Hai AZ, hai subnet public |
| Health check đúng đường dẫn | `aws elbv2 describe-target-groups --names todo-api-tf-tg --query "TargetGroups[0].[HealthCheckPath,HealthCheckIntervalSeconds,HealthyThresholdCount]"` | `/health 10 2` |

##### 7.2. Hỏi AWS

| Kiểm tra | Lệnh / nơi xem | Kết quả đúng |
|---|---|---|
| Mọi target healthy | `describe-target-health` | Mọi dòng `healthy` |
| Vì sao target unhealthy | `describe-target-health`, các trường `Reason` và `Description`; hoặc console **Resource map → Unhealthy target map** | Đọc mã lỗi: `ResponseCodeMismatch` (sai path/mã), `Timeout` (SG chặn, app treo), `FailedHealthChecks` (app không nghe cổng) |
| ALB có trả lỗi không | **CloudWatch → Metrics → ApplicationELB**: `HTTPCode_ELB_5XX_Count`, `HTTPCode_Target_5XX_Count`, `UnHealthyHostCount` | ELB 5xx gần 0. ELB 5xx cao mà Target 5xx thấp: lỗi giữa ALB và máy (SG chặn, máy hỏng). Bài 47 đặt alarm |

##### 7.3. Thử thật

| Thử | Cách | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| ALB chia đều | `curl` 10 lần `/api/info` | Hai host khác nhau, gần 5/5 | Một máy `unhealthy`; chỉ chọn một AZ |
| Không gọi thẳng được máy | Gọi IP private của máy từ laptop | Không tới (không có đường) | Máy lỡ có IP public và SG mở rộng |
| Rút máy không lỗi | Mục 5.2 | Không có 5xx khi deregister | `deregistration_delay` quá ngắn so với request dài nhất |
| Máy hỏng bị bỏ qua | Mục 5.1 | Sau vài giây mọi request đi máy còn lại | Health check interval/threshold quá lớn |

#### Dọn tài nguyên

**Phần CLI** (mục 2–5): xoá theo thứ tự ngược với lúc tạo. Lần chạy thật gặp một lỗi đáng biết:

```bash
aws elbv2 delete-load-balancer --load-balancer-arn $ALB
aws elbv2 wait load-balancers-deleted --load-balancer-arns $ALB
aws elbv2 delete-target-group --target-group-arn $TG
aws ec2 terminate-instances --instance-ids $IA $IB --query "TerminatingInstances[].[InstanceId,CurrentState.Name]" --output text
aws ec2 wait instance-terminated --instance-ids $IA $IB
aws ec2 delete-security-group --group-id $SGP --output text   # xoá SG app trước vì nó tham chiếu SG của ALB
aws ec2 delete-security-group --group-id $SGA --output text
```

```
aws: [ERROR]: An error occurred (ResourceInUse) when calling the DeleteTargetGroup operation: Target group 'arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-tg/9b815471e9befb31' is currently in use by a listener or a rule
i-03d4d3cf3e1e8bca2	shutting-down
i-088feff336c6cce25	shutting-down
sg-0413a14d81daa4a34	True
sg-099e7ad4f0e149118	True
```

ALB đã xoá xong nhưng có vẻ AWS chưa kịp ghi nhận rằng listener của nó cũng đã mất. Chạy lại lệnh xoá target group sau vài giây là được:

```bash
aws elbv2 delete-target-group --target-group-arn $TG && echo OK
```

```
OK
```

**Stack `infra/alb`**: **giữ lại** nếu học Bài 17 ngay. Nếu dừng ở đây:

```bash
cd infra/alb && terraform destroy
```

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| ALB, target group, hai máy, hai SG làm bằng CLI | Đã xoá | ALB và máy: có |
| Stack `infra/alb` (ALB, 2 máy) | Giữ cho Bài 17 | **Có**, khoảng 0,057 USD/giờ (gần 1,4 USD/ngày) |
| Stack `network` | Giữ | Không |

#### Tóm tắt

- **ELB** có bốn loại: **ALB** (HTTP, tầng 7), **NLB** (TCP/UDP, tầng 4, IP tĩnh), **GWLB** (chuyển gói tin qua thiết bị bảo mật), **Classic** (cũ). Web và API thì dùng ALB.
- Một request đi qua **listener** (cổng, giao thức), được **rule** hoặc hành động mặc định chuyển tới một **target group**, rồi tới một **target** đang healthy. Health check chỉ chạy khi target group đã gắn vào listener.
- ALB cần **ít nhất hai AZ**, mỗi AZ một subnet; internet-facing thì đặt ở subnet public. Máy đặt ở subnet private, SG chỉ nhận từ **SG của ALB**. Luôn dùng **tên DNS** của ALB, IP của nó có thể đổi.
- Health check: lab dùng interval 10 giây, threshold 2/2 nên phát hiện trong khoảng 20 giây. Khi **mọi** target đều unhealthy, ALB chuyển sang **fail open**. `/health` không nên phụ thuộc database.
- Tắt máy đột ngột làm vài request lỗi (**502**, treo). **Deregister trước** để ALB **draining** (mặc định 300 giây) thì không lỗi request nào. Target group rỗng trả **503**.
- Có load balancer thì app phải **stateless**: dữ liệu ở database, session ở cache dùng chung.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Chia traffic HTTP/HTTPS cho nhiều máy, định tuyến theo path hoặc host" | **ALB** |
| "TCP/UDP, hàng triệu request mỗi giây, độ trễ cực thấp, IP tĩnh" | **NLB** |
| "Đưa traffic qua firewall/IDS của bên thứ ba một cách trong suốt" | **GWLB** |
| "Máy hỏng phải tự động ngừng nhận traffic" | **Health check** của target group |
| "Gỡ máy khỏi load balancer mà không cắt request đang chạy" | **Deregistration delay** (connection draining) |
| "Máy chỉ được nhận traffic từ load balancer" | SG của máy cho phép **SG của load balancer** làm nguồn |
| "Máy app không được lộ ra Internet" | Máy ở **subnet private**; ALB **internet-facing** ở subnet public |
| "Load balancer cho tầng nội bộ (web gọi app)" | ALB scheme **internal** |
| "Ứng dụng cần IP thật của người dùng sau ALB" | Header **X-Forwarded-For** |
| "Chịu được mất một AZ" | Load balancer và target trải **ít nhất hai AZ** |
| "Người dùng thấy dữ liệu lúc có lúc không sau khi thêm load balancer" | App lưu trạng thái trên máy: chuyển sang **stateless** (RDS, DynamoDB, ElastiCache) |
| "ALB trả 503" | Target group **không có target** đăng ký |
| "ALB trả 502" | Target từ chối hoặc đóng kết nối, app không chạy, hoặc trả về sai định dạng |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy API REST trên EC2 trong hai AZ. Họ muốn một điểm vào duy nhất, tự bỏ qua máy hỏng, và sau này route `/api/*` và `/admin/*` tới hai nhóm máy khác nhau. Chọn gì?

- A. Network Load Balancer.
- B. Application Load Balancer với hai target group.
- C. Route 53 với hai bản ghi A trỏ vào IP của từng máy.
- D. Một Elastic IP gắn lần lượt vào máy còn chạy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Route theo path là việc của tầng 7, chỉ ALB làm được; mỗi nhóm máy là một target group, có health check riêng. A chỉ thấy IP và cổng. C không biết máy nào hỏng nếu không có health check của Route 53, và người dùng còn cache DNS. D phải tự viết script chuyển IP, chậm và dễ sai.
</details>

**Câu 2.** Các máy EC2 sau ALB nằm trong subnet private. Cách cấu hình Security Group nào an toàn nhất cho máy?

- A. Cho phép cổng app từ `0.0.0.0/0`.
- B. Cho phép cổng app từ dải CIDR của các subnet public.
- C. Cho phép cổng app từ Security Group của ALB.
- D. Không cần SG vì máy ở subnet private.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Chỉ những gì mang SG của ALB mới vào được, kể cả khi ALB thêm node, đổi IP. B rộng hơn cần thiết: mọi máy khác trong subnet public cũng vào được. A mở cho mọi nguồn có đường tới máy. D sai: SG luôn áp dụng, và subnet private vẫn nhận traffic từ trong VPC.
</details>

**Câu 3.** Mỗi lần deploy, đội vận hành terminate máy cũ và thấy một số người dùng bị lỗi 502 trong vài giây. Cách sửa đơn giản nhất?

- A. Tăng health check interval lên 300 giây.
- B. Deregister máy khỏi target group trước, chờ hết deregistration delay rồi mới terminate máy.
- C. Bật deletion protection cho ALB.
- D. Chuyển sang NLB.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Khi deregister, ALB ngừng gửi request mới và chờ request đang chạy xong (trạng thái `draining`). Lab ở mục 5.2 không có lỗi nào, khác với mục 5.1 tắt đột ngột. A làm phát hiện máy hỏng chậm hơn. C chỉ chặn xoá ALB. D không giải quyết việc cắt request.
</details>

**Câu 4.** Sau một lần deploy, mọi target trong target group đều `unhealthy` với lý do `Target.ResponseCodeMismatch`, nhưng người dùng vẫn truy cập được. Giải thích nào đúng?

- A. ALB đang trả nội dung từ cache.
- B. Khi mọi target đều unhealthy, ALB gửi request tới tất cả target (fail open).
- C. Route 53 đã chuyển traffic sang region khác.
- D. `ResponseCodeMismatch` không ảnh hưởng tới routing.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Lab ở mục 5.3 thấy đúng như vậy. Nguyên nhân thường là bản mới đổi hoặc bỏ đường dẫn health check, hay trả mã khác 200. A: ALB không cache. D sai: target unhealthy bình thường sẽ không nhận request.
</details>

**Câu 5.** Một ứng dụng web lưu giỏ hàng trong bộ nhớ của máy. Sau khi đặt ba máy sau ALB, người dùng báo giỏ hàng lúc có lúc mất. Giải pháp lâu dài tốt nhất?

- A. Bật sticky session trên target group.
- B. Giảm xuống còn một máy.
- C. Lưu session vào ElastiCache hoặc DynamoDB để mọi máy dùng chung.
- D. Tăng deregistration delay.

<details markdown="1">
<summary>Đáp án</summary>

**C.** App trở thành stateless: request rơi vào máy nào cũng thấy cùng giỏ hàng, và máy hỏng cũng không làm mất dữ liệu. A chữa tạm được, nhưng khi một máy hỏng thì người dùng của máy đó vẫn mất giỏ hàng, và tải chia không đều (Bài 17). B bỏ mất lợi ích của load balancer. D không liên quan.
</details>

Bài 17 dùng tiếp ALB này: thêm **listener rule** để route theo path và host, chia traffic giữa **v1 và v2**, thử **sticky session**, tìm hiểu **cross-zone**, rồi dựng một **NLB** để so sánh.
