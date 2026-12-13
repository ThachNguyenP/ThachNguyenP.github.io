---
layout: post
title:  "241. AWS cho backend developer (Bài 18: Auto Scaling phần 1: launch template, Auto Scaling Group, tự thay máy hỏng, instance refresh)."
date:   2026-11-30 10:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2, Auto Scaling, Launch Template, Instance Refresh, ALB, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 18
---
Ở Bài 16 và 17, máy chạy API do ta tạo bằng tay (hoặc bằng `aws_instance` trong Terraform). Cách đó có ba vấn đề:

- **Máy hỏng thì không ai thay.** ALB ngừng gửi request cho nó, nhưng hệ thống chỉ còn một máy cho tới khi bạn phát hiện và tạo máy mới.
- **Deploy bản mới là việc tay.** Ở Bài 17 ta phải tạo hẳn hai máy v2 và một target group mới.
- **Không tự tăng giảm theo tải.** Đây là chuyện của Bài 19.

**Auto Scaling Group** (ASG) giải quyết cả ba. Bài này lo hai việc đầu: mô tả máy bằng **launch template**, để ASG giữ đủ số máy, tự thay máy hỏng, và dùng **instance refresh** để thay toàn bộ máy sang bản mới mà không gián đoạn.

> **Trong bài này**
> - Bạn sẽ làm được: tạo **launch template** và hiểu vì sao nó thay launch configuration; tạo **Auto Scaling Group** gắn với target group của ALB, đặt min/desired/max, chọn **health check EC2 hay ELB**, **grace period**, **instance maintenance policy**; tự tay xoá một máy và xem ASG thay nó; xem điều gì xảy ra khi health check sai đường dẫn; deploy từ v1 lên v2 bằng **instance refresh** mà không có request nào lỗi; làm lại tất cả bằng Terraform, nơi đổi một biến là chạy instance refresh.
> - Lab: 60 phút. Chi phí: khoảng **0,1 USD**. ASG và launch template miễn phí; bạn trả tiền ALB (0,0252 USD/giờ cộng IPv4 public) và các máy `t4g.micro` (0,0106 USD/giờ mỗi máy).
> - Đề thi SAA-C03: D2 và D3. Đề hay hỏi: health check EC2 hay ELB, grace period, máy được chọn để xoá khi scale in, launch template hay launch configuration, ASG nhiều AZ.

> **Thuật ngữ trong bài**
> - **Launch template**: bản mô tả máy (AMI, loại máy, SG, user data…), có nhiều **version**.
> - **Auto Scaling Group (ASG)**: nhóm máy cùng một launch template. ASG giữ số máy bằng **desired capacity**, trong khoảng **min** và **max**.
> - **Scale out / scale in**: thêm máy / bớt máy.
> - **Health check grace period**: khoảng thời gian sau khi máy khởi động mà ASG chưa xét health check, để app kịp chạy.
> - **Instance refresh**: ASG thay lần lượt các máy hiện có bằng máy mới theo launch template mới.
> - **Instance maintenance policy**: quy định khi thay máy thì giữ tối thiểu bao nhiêu phần trăm máy healthy và được vượt tối đa bao nhiêu.

#### 1. ASG làm gì

##### 1.1. Ba mảnh ghép

![Sơ đồ: Launch template (AMI, t4g.micro, SG, user data, IMDSv2, version 1 và 2) → Auto Scaling Group (min 2, desired 2, max 4, subnet private a và b, health check EC2 + ELB, grace period 120 s, maintenance 100%–200%) giữ số máy trong hai AZ; ALB → target group → máy; target group gửi kết quả health check về ASG vì health check type là ELB; khung đỏ: máy hỏng thì ASG đánh dấu Unhealthy, tạo máy mới, chờ máy mới khoẻ rồi xoá máy cũ; đã bị đánh dấu Unhealthy thì luôn bị thay]({{ site.baseurl }}/assets/images/post_241/asg-flow.svg)

| Mảnh | Vai trò | Ví von |
|---|---|---|
| **Launch template** | Tạo máy *thế nào* | Bản vẽ |
| **Auto Scaling Group** | Tạo *bao nhiêu*, ở *đâu*, thay khi nào | Quản đốc giữ đủ người trong ca |
| **Target group / ALB** | Gửi request tới máy nào, máy nào healthy | Bàn tiếp tân |

ASG gắn với target group thì máy mới **tự đăng ký** vào target group, máy bị xoá **tự huỷ đăng ký** (có deregistration delay như Bài 16, mục 5.2). Bạn không còn gọi `register-targets` nữa.

##### 1.2. Min, desired, max

| Số | Nghĩa là gì | Lab |
|---|---|---|
| **Min** | Không bao giờ ít hơn số máy này | 2: luôn có một máy mỗi AZ |
| **Desired** | Số máy ASG đang cố giữ. Bạn đặt tay, hoặc scaling policy đổi (Bài 19) | 2 |
| **Max** | Không bao giờ nhiều hơn. Chặn hoá đơn khi có lỗi hay khi bị tấn công | 4 |

Desired phải nằm trong `[min, max]`. Đặt `desired = 5` khi `max = 4` thì bị từ chối (mục 5.3).

##### 1.3. Health check: EC2 hay ELB

| Loại | ASG coi máy hỏng khi | Bắt được | Không bắt được |
|---|---|---|---|
| **EC2** (luôn bật) | Máy không còn `running` (bị stop hay terminate), hoặc status check của EC2 báo lỗi | Máy hỏng, phần cứng lỗi | App bị treo hay đã thoát, nhưng máy vẫn chạy |
| **ELB** (bật thêm) | Target group báo máy `unhealthy` | Cả trường hợp app không chạy, cổng không mở, hay `/health` trả lỗi | |
| **EBS**, **VPC Lattice** (bật thêm) | Ổ đĩa đứng; VPC Lattice báo hỏng | | |

Có ALB thì **nên bật ELB**: máy vẫn chạy nhưng app đã ngừng là lỗi hay gặp nhất, và chỉ health check của target group mới phát hiện được.

##### 1.4. Launch template hay launch configuration

Launch configuration là cách cũ: không có version, không sửa được, thiếu nhiều tính năng mới (nhiều loại máy, Spot kết hợp On-Demand…). AWS đã ngừng thêm loại máy mới cho launch configuration và khuyên chuyển hết sang launch template. Trên console, wizard tạo ASG vẫn còn nút *Switch to launch configuration* (ảnh mục 4.1), nhưng bài này và bạn nên dùng **launch template**.

#### 2. Chuẩn bị: ALB và target group chưa có máy

Dựng lại ALB, target group và hai SG như Bài 16 bằng một script ngắn. Khác Bài 16 ở chỗ: **không tạo máy nào**, ASG sẽ tạo.

<details markdown="1">
<summary><code>prep.sh</code></summary>

```bash
#!/bin/bash
# Dựng lại ALB, target group, hai SG như Bài 16 (chưa có máy nào)
set -euo pipefail
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
sub() { aws ec2 describe-subnets --filters Name=tag:Name,Values=$1 --query "Subnets[0].SubnetId" --output text; }
PUB_A=$(sub todo-public-a); PUB_B=$(sub todo-public-b); PRIV_A=$(sub todo-private-a); PRIV_B=$(sub todo-private-b)
TAG='{Key=Project,Value=aws-lab}'
SGALB=$(aws ec2 create-security-group --group-name todo-alb-sg --description "ALB: HTTP 80 from anywhere" --vpc-id $VPC \
  --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=todo-alb-sg},$TAG]" --query GroupId --output text)
SGAPP=$(aws ec2 create-security-group --group-name todo-app-sg --description "todo API: 8000 only from ALB" --vpc-id $VPC \
  --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=todo-app-sg},$TAG]" --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SGALB --protocol tcp --port 80 --cidr 0.0.0.0/0 > /dev/null
aws ec2 authorize-security-group-ingress --group-id $SGAPP --protocol tcp --port 8000 --source-group $SGALB > /dev/null
TG=$(aws elbv2 create-target-group --name todo-asg-tg --protocol HTTP --port 8000 --vpc-id $VPC \
  --health-check-path /health --health-check-interval-seconds 10 --healthy-threshold-count 2 --unhealthy-threshold-count 2 \
  --tags Key=Project,Value=aws-lab --query "TargetGroups[0].TargetGroupArn" --output text)
aws elbv2 modify-target-group-attributes --target-group-arn $TG --attributes Key=deregistration_delay.timeout_seconds,Value=30 > /dev/null
ALB=$(aws elbv2 create-load-balancer --name todo-asg-alb --subnets $PUB_A $PUB_B --security-groups $SGALB \
  --tags Key=Project,Value=aws-lab --query "LoadBalancers[0].LoadBalancerArn" --output text)
aws elbv2 create-listener --load-balancer-arn $ALB --protocol HTTP --port 80 \
  --default-actions Type=forward,TargetGroupArn=$TG > /dev/null
DNS=$(aws elbv2 describe-load-balancers --load-balancer-arns $ALB --query "LoadBalancers[0].DNSName" --output text)
printf 'VPC=%s\nPRIV_A=%s\nPRIV_B=%s\nSGALB=%s\nSGAPP=%s\nTG=%s\nALB=%s\nDNS=%s\n' $VPC $PRIV_A $PRIV_B $SGALB $SGAPP $TG $ALB $DNS | tee ids.env
```
</details>

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
bash prep.sh && source ids.env
```

```
VPC=vpc-03bee699b4f3f2d20
PRIV_A=subnet-01e71865df0527b83
PRIV_B=subnet-0f284a9265b64c077
SGALB=sg-0217576ed78002632
SGAPP=sg-0f302823c83630bdb
TG=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tg/0bfb9195729aa5bc
ALB=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-asg-alb/0801f0d0d77ba044
DNS=todo-asg-alb-439876975.ap-southeast-1.elb.amazonaws.com
```

User data dùng lại file `userdata-v1.sh` và `userdata-v2.sh` của Bài 16 (cài todo API thành service systemd, chỉ khác dòng `APP_VERSION`).

#### 3. Launch template

##### 3.1. Trên console

**EC2 → Launch templates → Create launch template**. Form gần như giống hệt form tạo máy ở Bài 12. Những chỗ khác:

![Create launch template: Launch template name todo-api-lt-console; Template version description v1; Auto Scaling guidance: Provide guidance to help me set up a template that I can use with EC2 Auto Scaling (đã tick); Template tags; Source template]({{ site.baseurl }}/assets/images/post_241/console-01-lt-name.jpg)

![Network settings: Subnet: Don't include in launch template (khi chọn subnet, một network interface được thêm vào template); Availability Zone: Don't include in launch template, Not applicable for EC2 Auto Scaling; Firewall: Select existing security group; Security groups]({{ site.baseurl }}/assets/images/post_241/console-02-lt-network.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Launch template name** | Tên, duy nhất trong region | `todo-api-lt` | |
| **Template version description** | Ghi chú cho version này | `v1` | Ghi rõ đổi gì: "v2: app 2.0", "AMI tháng 12" |
| **Auto Scaling guidance** | Console đánh dấu các ô ASG cần và ẩn những ô không hợp | Tích chọn | |
| **AMI, Instance type** | Như Bài 12 | AL2023 arm64, `t4g.micro` | |
| **Key pair** | Như Bài 12 | Không | Bài 13: dùng Session Manager thay SSH |
| **Subnet / AZ** | **Để trống**: ASG chọn subnet. Ghi subnet vào template thì ASG không rải máy ra nhiều AZ được | Don't include | |
| **Security groups** | SG của máy | `todo-app-sg` | |
| **Advanced details → User data, Metadata** | Như Bài 13 | user data v1, IMDSv2 bắt buộc | |
| **Resource tags** | Tag cho máy, ổ đĩa tạo từ template | `Name`, `Project` | |

Điều cần nhớ: **ô nào để trống thì không được ghi vào template**. Tạo máy từ template sẽ dùng giá trị mặc định hoặc giá trị ASG đưa vào (subnet).

Tôi không bấm **Create** ở form này, mà tạo bằng CLI cho dễ lặp lại.

##### 3.2. Bằng CLI

Nội dung template viết thành JSON. User data phải mã hoá **base64**:

```bash
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
cat > lt-v1.json <<EOF
{
  "ImageId": "$AMI",
  "InstanceType": "t4g.micro",
  "SecurityGroupIds": ["$SGAPP"],
  "UserData": "$(base64 -i userdata-v1.sh | tr -d '\n')",
  "MetadataOptions": {"HttpTokens": "required", "HttpEndpoint": "enabled"},
  "TagSpecifications": [
    {"ResourceType": "instance", "Tags": [{"Key": "Name", "Value": "todo-asg-api"}, {"Key": "Project", "Value": "aws-lab"}]},
    {"ResourceType": "volume", "Tags": [{"Key": "Project", "Value": "aws-lab"}]}
  ]
}
EOF
aws ec2 create-launch-template --launch-template-name todo-api-lt --version-description v1 \
  --launch-template-data file://lt-v1.json \
  --tag-specifications 'ResourceType=launch-template,Tags=[{Key=Project,Value=aws-lab}]' \
  --query "LaunchTemplate.[LaunchTemplateId,LaunchTemplateName,DefaultVersionNumber,LatestVersionNumber]" --output text
aws ec2 describe-launch-template-versions --launch-template-name todo-api-lt \
  --query "LaunchTemplateVersions[].[VersionNumber,VersionDescription,LaunchTemplateData.InstanceType,LaunchTemplateData.ImageId]" --output text
```

```
lt-0e881f335aa6339c2	todo-api-lt	1	1
1	v1	t4g.micro	ami-0ab7d9cfc30047a18
```

Template có hai con số: **default version** (bản dùng khi không nói gì) và **latest version** (bản mới nhất). Lúc mới tạo, cả hai đều là 1. Khi chỉ định version cho ASG, có ba cách: một số cụ thể (`1`), `$Default`, hoặc `$Latest`.

#### 4. Auto Scaling Group

##### 4.1. Trên console

**EC2 → Auto Scaling groups → Create Auto Scaling group**. Wizard có 7 bước, bài này đi qua những bước quan trọng.

**Bước 1: chọn launch template.**

![Launch template: todo-api-lt; Version: Default (1); Description v1; Launch template lt-0e881f335aa6339c2; Instance type t4g.micro; AMI ID ami-0ab7d9cfc30047a18; Security groups -; Request Spot Instances: No; Key pair name -; Security group IDs sg-0f302823c83630bdb; liên kết Switch to launch configuration]({{ site.baseurl }}/assets/images/post_241/console-03-asg-lt.jpg)

**Bước 2: mạng.**

![VPC: vpc-03bee699b4f3f2d20 (todo-vpc) 10.0.0.0/16; Availability Zones and subnets: apse1-az1 (ap-southeast-1a) subnet todo-private-a 10.0.10.0/24 và apse1-az2 (ap-southeast-1b) subnet todo-private-b 10.0.11.0/24]({{ site.baseurl }}/assets/images/post_241/console-04-asg-network.jpg)

![Availability Zone distribution: Balanced best effort (đang chọn: nếu tạo máy ở một AZ thất bại thì thử AZ khoẻ khác); Balanced only (cứ thử tiếp ở AZ đang lỗi để giữ cân bằng); Reservations Then Balanced (ưu tiên Capacity Reservation)]({{ site.baseurl }}/assets/images/post_241/console-05-asg-az-distribution.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **VPC** | VPC của các máy | `todo-vpc` | |
| **Availability Zones and subnets** | Các subnet ASG được tạo máy. ASG **chia đều máy giữa các AZ** | `todo-private-a`, `todo-private-b` | Production: ít nhất 2, tốt nhất 3 AZ |
| **AZ distribution** | Một AZ không tạo được máy thì làm gì | **Balanced best effort**: chuyển sang AZ khác | *Balanced only* khi bắt buộc chia đều (ví dụ phần mềm cần số máy bằng nhau mỗi AZ) |

**Bước 3: gắn load balancer và health check.**

![Attach to an existing load balancer: Choose from your load balancer target groups (Application, Network hoặc Gateway Load Balancer); Existing load balancer target groups: todo-asg-tg | HTTP, Application Load Balancer: todo-asg-alb]({{ site.baseurl }}/assets/images/post_241/console-06-asg-attach-tg.jpg)

![Health checks: EC2 health checks Always enabled; Additional health check types: Turn on Elastic Load Balancing health checks (Recommended, đã tick) và ghi chú EC2 Auto Scaling sẽ bắt đầu dựa vào health check của ELB, nên kiểm tra cấu hình health check trước để tránh bị xoá máy ngoài ý muốn; Turn on VPC Lattice health checks (xám); Turn on Amazon EBS health checks; Health check grace period 300 seconds]({{ site.baseurl }}/assets/images/post_241/console-07-asg-health-checks.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Load balancing** | Không có / gắn target group có sẵn / tạo LB mới | Gắn `todo-asg-tg` | |
| **Turn on ELB health checks** | Dùng kết quả health check của target group để thay máy. Console cảnh báo đúng chỗ: health check cấu hình sai thì máy không có lỗi cũng bị thay (mục 5.2) | Tích chọn | |
| **EBS health checks** | Thay máy khi ổ đĩa đứng | Không | App ghi đĩa nhiều, cần phát hiện ổ treo |
| **Health check grace period** | Bao lâu sau khi máy chạy thì mới tính health check. Mặc định console 300 giây | **120** giây | Bằng thời gian máy khởi động + app sẵn sàng. Ngắn quá: máy chưa kịp chạy đã bị thay, vòng lặp tạo/xoá. Dài quá: máy hỏng lâu mới bị thay |

**Bước 4: số máy và cách thay máy.**

![Group size: Desired capacity type Units (number of instances); Desired capacity 2; Scaling: Min desired capacity 2, Max desired capacity 4; Automatic scaling: No scaling policies (đang chọn) hoặc Target tracking scaling policy]({{ site.baseurl }}/assets/images/post_241/console-08-asg-size.jpg)

![Instance maintenance policy: No policy (Mixed behavior); Launch before terminating (đang chọn: tạo máy mới, chờ sẵn sàng rồi mới xoá máy cũ, Prioritize availability); Terminate and launch (Control costs); Custom behavior (Flexible); Set healthy percentage: Min 100% to Max 110% of 2 instances, This range is currently within your group's scaling limits]({{ site.baseurl }}/assets/images/post_241/console-09-asg-maintenance.jpg)

![Additional settings: Instance scale-in protection (Enable instance scale-in protection); Monitoring (Enable group metrics collection within CloudWatch); Default instance warmup (Enable default instance warmup); Auto Scaling group deletion protection: None (default), Prevent force deletion]({{ site.baseurl }}/assets/images/post_241/console-10-asg-additional.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Desired / Min / Max** | Mục 1.2 | 2 / 2 / 4 | |
| **Automatic scaling** | Thêm target tracking ngay lúc tạo | No scaling policies | Bài 19 |
| **Instance maintenance policy** | Khi thay máy (máy hỏng, instance refresh, cân bằng AZ): tạo trước rồi xoá, hay xoá trước rồi tạo | **Launch before terminating**, min 100% | *Terminate and launch* để tiết kiệm khi chấp nhận thiếu máy một lúc |
| **Max healthy percentage** | Được tạm có tối đa bao nhiêu phần trăm máy so với desired | 200% (CLI) | Console gợi ý 110%; với 2 máy, 200% cho phép tạo cả 2 máy mới cùng lúc |
| **Instance scale-in protection** | Máy mới không bị chọn để xoá khi scale in | Tắt | Máy đang làm việc dài (job) không được ngắt |
| **Group metrics collection** | Gửi số máy (`GroupInServiceInstances`…) lên CloudWatch, mỗi phút, miễn phí | Tắt | Nên bật ở production (Bài 47) |
| **Default instance warmup** | Bao lâu sau khi chạy thì số liệu của máy mới được tính vào scaling | Tắt | Bài 19 |
| **Deletion protection** | Chặn xoá ASG khi còn máy | None | Production |

Các bước 5–7 (thông báo SNS, tag, xem lại) không có gì mới. Tôi bấm **Cancel** ở đây và tạo bằng CLI.

##### 4.2. Bằng CLI

```bash
aws autoscaling create-auto-scaling-group --auto-scaling-group-name todo-api-asg \
  --launch-template LaunchTemplateName=todo-api-lt,Version='$Latest' \
  --min-size 2 --max-size 4 --desired-capacity 2 \
  --vpc-zone-identifier "$PRIV_A,$PRIV_B" \
  --target-group-arns $TG \
  --health-check-type ELB --health-check-grace-period 120 \
  --instance-maintenance-policy MinHealthyPercentage=100,MaxHealthyPercentage=200 \
  --tags Key=Project,Value=aws-lab,PropagateAtLaunch=true && echo created
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-api-asg \
  --query "AutoScalingGroups[0].[MinSize,DesiredCapacity,MaxSize,HealthCheckType,HealthCheckGracePeriod]" --output text
```

```
created
2	2	4	ELB	120
```

| Tham số CLI | Ô trên console |
|---|---|
| `--launch-template …,Version='$Latest'` | Bước 1. `$Latest`: máy mới luôn dùng version mới nhất. Để trong nháy đơn để shell không hiểu `$Latest` là biến |
| `--vpc-zone-identifier` | Bước 2, các subnet cách nhau dấu phẩy |
| `--target-group-arns` | Bước 3, gắn target group |
| `--health-check-type ELB`, `--health-check-grace-period` | Bước 3 |
| `--instance-maintenance-policy` | Bước 4 |
| `--tags …,PropagateAtLaunch=true` | Tag gắn lên ASG **và** lên mọi máy ASG tạo |

##### 4.3. Máy lên

```bash
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-api-asg \
  --query "AutoScalingGroups[0].Instances[].[InstanceId,AvailabilityZone,LifecycleState,HealthStatus,LaunchTemplate.Version]" --output text
aws elbv2 describe-target-health --target-group-arn $TG --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output text
for i in $(seq 1 10); do curl -s http://$DNS/api/info | jq -r '.version+" "+.host'; done | sort | uniq -c
aws autoscaling describe-scaling-activities --auto-scaling-group-name todo-api-asg --query "Activities[].[StartTime,StatusCode,Description]" --output text
```

```
i-08a77bc3239c82b60	ap-southeast-1b	InService	Healthy	1
i-096a3661b1466cf68	ap-southeast-1a	InService	Healthy	1
i-096a3661b1466cf68	healthy
i-08a77bc3239c82b60	healthy
   5 v1 ip-10-0-10-116.ap-southeast-1.compute.internal
   5 v1 ip-10-0-11-128.ap-southeast-1.compute.internal
2026-12-09T07:37:06.729000+00:00	Successful	Launching a new EC2 instance: i-096a3661b1466cf68
2026-12-09T07:37:06.672000+00:00	Successful	Launching a new EC2 instance: i-08a77bc3239c82b60
```

- ASG tạo hai máy, **mỗi AZ một máy**, cả hai dùng launch template version 1.
- Máy **tự vào target group**. Tạo ASG lúc 07:37:00, target `healthy` lúc 07:37:29: chưa tới 30 giây, nhờ app nhỏ và AMI có sẵn Python.
- `describe-scaling-activities` là **nhật ký** của ASG: mọi lần tạo/terminate máy và **lý do**. Khi máy bị thay mà không hiểu vì sao, xem ở đây đầu tiên.

Trên console:

![todo-api-asg Capacity overview: ARN của ASG; Desired capacity 2; Scaling limits 2 - 4; Desired capacity type Units (number of instances); Status At desired capacity; Date created Wed Dec 09 2026 14:37:00 GMT+0700; các tab Details, Integrations, Automatic scaling, Instance management, Instance refresh, Activity, Monitoring, Tags]({{ site.baseurl }}/assets/images/post_241/console-11-asg-overview.jpg)

Máy do ASG tạo có thêm tag `aws:autoscaling:groupName`, cộng với tag từ launch template và tag `PropagateAtLaunch` của ASG:

```bash
aws ec2 describe-instances --filters Name=tag:aws:autoscaling:groupName,Values=todo-api-asg Name=instance-state-name,Values=running \
  --query "Reservations[0].Instances[0].Tags[?Key=='Name'||Key=='Project'||Key=='aws:autoscaling:groupName']" --output text
```

```
aws:autoscaling:groupName	todo-api-asg
Name	todo-asg-api
Project	aws-lab
```

#### 5. Làm hỏng thử

Máy nằm trong subnet private, không có NAT nên không vào được bằng Session Manager (Bài 13). Ta làm hỏng từ bên ngoài, bằng API. Trong lúc thử, một vòng `curl` gọi `/api/info` mỗi 0,5–1 giây để đếm lỗi.

##### 5.1. Một máy bị xoá đột ngột

Terminate thẳng máy ở AZ a bằng EC2, không qua ASG:

```bash
VICTIM=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-api-asg \
  --query "AutoScalingGroups[0].Instances[?AvailabilityZone=='ap-southeast-1a'].InstanceId" --output text)
aws ec2 terminate-instances --instance-ids $VICTIM --query "TerminatingInstances[0].CurrentState.Name" --output text
# rồi mỗi 10 giây xem ASG và target group
```

<details markdown="1">
<summary>Theo dõi mỗi 10 giây (rút gọn)</summary>

```
07:37:43 $ aws ec2 terminate-instances --instance-ids i-096a3661b1466cf68
shutting-down
07:37:54 ASG: i-08a77bc3239c82b60 InService Healthy;i-096a3661b1466cf68 InService Healthy;  TG: i-096a3661b1466cf68 healthy;i-08a77bc3239c82b60 healthy;
07:38:05 ASG: i-08a77bc3239c82b60 InService Healthy;i-096a3661b1466cf68 InService Healthy;  TG: i-08a77bc3239c82b60 healthy;
…
07:38:59 ASG: i-08a77bc3239c82b60 InService Healthy;i-096a3661b1466cf68 InService Healthy;  TG: i-08a77bc3239c82b60 healthy;
07:39:10 ASG: i-08a77bc3239c82b60 InService Healthy;i-096a3661b1466cf68 InService Unhealthy;  TG: i-08a77bc3239c82b60 healthy;
07:39:21 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Healthy;i-096a3661b1466cf68 Terminating Unhealthy;  TG: i-08a77bc3239c82b60 healthy;i-054fbf5bcd30fa4f4 initial;
07:39:32 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Healthy;i-096a3661b1466cf68 Terminating Unhealthy;  TG: i-08a77bc3239c82b60 healthy;i-054fbf5bcd30fa4f4 healthy;
…
07:39:53 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Healthy;  TG: i-08a77bc3239c82b60 healthy;i-054fbf5bcd30fa4f4 healthy;
```
</details>

```bash
aws autoscaling describe-scaling-activities --auto-scaling-group-name todo-api-asg --max-items 2 \
  --query "Activities[].[StartTime,EndTime,Description,Cause]" --output text
```

```
2026-12-09T07:39:14.356000+00:00	2026-12-09T07:39:19+00:00	Launching a new EC2 instance: i-054fbf5bcd30fa4f4	At 2026-12-09T07:39:12Z an instance was launched in response to an unhealthy instance needing to be replaced.
2026-12-09T07:39:12.788000+00:00	2026-12-09T07:39:44+00:00	Terminating EC2 instance: i-096a3661b1466cf68	At 2026-12-09T07:39:12Z an instance was taken out of service in response to an EC2 health check indicating it has been terminated or stopped.
```

| Lúc | Chuyện gì xảy ra |
|---|---|
| 07:37:43 | Terminate máy AZ a |
| 07:37:45 – 07:38:01 | Request lỗi: **6 lần 502**, 3 lần timeout (`curl -m 3`). Giống Bài 16, mục 5.1: máy mất đột ngột thì ALB chưa biết ngay |
| ~07:38:05 | Target group bỏ máy đã mất ra. Từ đây mọi request 200, nhưng **chỉ còn một máy** |
| 07:39:12 | ASG mới nhận ra máy không còn chạy (*EC2 health check indicating it has been terminated*), khoảng **1,5 phút** sau |
| 07:39:14 | ASG tạo máy mới ở **đúng AZ a** để giữ cân bằng |
| 07:39:32 | Máy mới `healthy` trong target group. Trở lại 2 máy, **không ai phải làm gì** |

Tổng cộng: 361 request 200, 6 lỗi 502, 3 timeout trong 4 phút. Lỗi trong khoảng 18 giây đầu là do máy mất đột ngột, và ASG không tránh được điều này. Điều ASG mang lại là hệ thống **tự trở về đủ số máy** sau khoảng 2 phút.

##### 5.2. Health check sai đường dẫn

Health check type là ELB nên **target group nói máy hỏng thì ASG thay máy**. Nếu chính health check bị cấu hình sai thì sao? Đổi đường dẫn sang `/healthz` (app không có đường dẫn này), để nguyên 4 phút 40 giây rồi sửa lại:

```bash
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /healthz --query "TargetGroups[0].HealthCheckPath" --output text
# theo dõi mỗi 10 giây ... rồi sửa lại
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /health --query "TargetGroups[0].HealthCheckPath" --output text
```

<details markdown="1">
<summary>Theo dõi mỗi 10 giây (rút gọn)</summary>

```
07:42:01 $ aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /healthz ...
/healthz
07:42:33 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Healthy;  TG: i-08a77bc3239c82b60 healthy;i-054fbf5bcd30fa4f4 unhealthy;
07:42:44 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Healthy;  TG: i-08a77bc3239c82b60 unhealthy;i-054fbf5bcd30fa4f4 unhealthy;
07:43:05 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Unhealthy;  TG: …
07:43:16 ASG: i-054fbf5bcd30fa4f4 InService Healthy;i-08a77bc3239c82b60 InService Unhealthy;i-09a0ba77449ec4e0f InService Healthy;  TG: i-09a0ba77449ec4e0f initial;…
07:43:27 ASG: … TG: i-09a0ba77449ec4e0f unhealthy;i-08a77bc3239c82b60 unhealthy;i-054fbf5bcd30fa4f4 unhealthy;
07:45:05 ASG: i-054fbf5bcd30fa4f4 InService Unhealthy;i-08a77bc3239c82b60 InService Unhealthy;i-09a0ba77449ec4e0f InService Healthy;  TG: (cả 3 unhealthy)
07:45:16 ASG: i-054fbf5bcd30fa4f4 InService Unhealthy;i-06532ab4a98f722fc InService Healthy;i-08a77bc3239c82b60 InService Unhealthy;i-09a0ba77449ec4e0f InService Healthy;  TG: … i-06532ab4a98f722fc initial
07:45:27 ASG: (4 máy)  TG: (cả 4 unhealthy)
…
07:46:44 $ aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /health ...
/health
07:47:21 ASG: i-0230a4027aacb3577 InService Healthy;i-054fbf5bcd30fa4f4 Terminating Unhealthy;i-06532ab4a98f722fc InService Healthy;i-08a77bc3239c82b60 InService Unhealthy;i-09a0ba77449ec4e0f InService Unhealthy;  TG: (máy cũ đã healthy lại)
07:49:09 ASG: i-0230a4027aacb3577 InService Healthy;i-06532ab4a98f722fc InService Healthy;i-08a77bc3239c82b60 Terminating Unhealthy;i-09a0ba77449ec4e0f Terminating Unhealthy;  TG: … draining
07:50:25 ASG: i-0230a4027aacb3577 InService Healthy;i-06532ab4a98f722fc InService Healthy;  TG: i-06532ab4a98f722fc healthy;i-0230a4027aacb3577 healthy;
```
</details>

```bash
aws autoscaling describe-scaling-activities --auto-scaling-group-name todo-api-asg --max-items 6 \
  --query "Activities[].[StartTime,Description,Cause]" --output text
```

```
2026-12-09T07:49:09.225000+00:00	Terminating EC2 instance: i-08a77bc3239c82b60	At 2026-12-09T07:49:09Z an instance was taken out of service in response to an ELB system health check failure.
2026-12-09T07:49:09.164000+00:00	Terminating EC2 instance: i-09a0ba77449ec4e0f	At 2026-12-09T07:49:09Z an instance was taken out of service in response to an ELB system health check failure.
2026-12-09T07:47:10.491000+00:00	Launching a new EC2 instance: i-0230a4027aacb3577	At 2026-12-09T07:47:08Z an instance was launched in response to an unhealthy instance needing to be replaced.
2026-12-09T07:47:08.743000+00:00	Terminating EC2 instance: i-054fbf5bcd30fa4f4	At 2026-12-09T07:47:08Z an instance was taken out of service in response to an ELB system health check failure.
2026-12-09T07:45:10.707000+00:00	Launching a new EC2 instance: i-06532ab4a98f722fc	At 2026-12-09T07:45:09Z an instance was launched in response to an unhealthy instance needing to be replaced.
2026-12-09T07:43:11.433000+00:00	Launching a new EC2 instance: i-09a0ba77449ec4e0f	At 2026-12-09T07:43:09Z an instance was launched in response to an unhealthy instance needing to be replaced.
```

Đọc theo thứ tự:

1. **07:42:44**: cả hai máy `unhealthy` trong target group. App vẫn chạy bình thường; chỉ health check hỏi sai chỗ.
2. **Người dùng không bị ảnh hưởng**: khi mọi target đều unhealthy, ALB *fail open*, vẫn gửi request cho tất cả (Bài 16, mục 5.3). 5 phút thử: 262 request 200, 1 lỗi 502, 1 timeout.
3. **ASG thì có**: lần lượt đánh dấu từng máy `Unhealthy` và tạo máy thay (07:43:09, 07:45:09). Máy thay cũng `unhealthy` (cùng health check sai). Nhóm tăng lên **4 máy**, đúng bằng max.
4. ASG **không terminate máy cũ** trong lúc lỗi: instance maintenance policy *Launch before terminating, min 100%* bắt nó chờ máy thay healthy rồi mới xoá, mà máy thay không bao giờ healthy. Nhờ vậy không có vòng lặp xoá–tạo liên tục. Tôi không thử *Terminate and launch*; với lựa chọn đó ASG terminate máy cũ trước rồi mới tạo máy mới, nên khi health check sai thì nhiều khả năng sẽ thành vòng xoá–tạo liên tục.
5. **Sửa xong (07:46:44), ASG vẫn xoá cả ba máy đã bị đánh dấu**, kể cả `i-08a77…` và `i-09a0b…` mà target group đã báo `healthy` trở lại. Máy đã bị ASG đánh dấu `Unhealthy` thì **không bao giờ tự healthy trở lại**; nó chắc chắn sẽ bị thay.

Kết quả: một lỗi cấu hình 5 phút làm ASG tạo thêm 3 máy và thay toàn bộ máy cũ. Bài học:

- Health check của target group nên hỏi một đường dẫn **nhẹ và ổn định** (`/health`), đừng hỏi đường dẫn phụ thuộc database hay dịch vụ ngoài. DB chậm một lúc mà health check trượt thì ASG sẽ thay hết máy, trong khi lỗi không nằm ở máy.
- Sửa health check thì thử trên target group không gắn ASG trước, hoặc tạm **suspend** tiến trình `ReplaceUnhealthy` của ASG (mục 7).
- **Max** đã chặn số máy tạo thêm ở 4.

##### 5.3. Desired vượt max

```bash
aws autoscaling set-desired-capacity --auto-scaling-group-name todo-api-asg --desired-capacity 5
```

```
aws: [ERROR]: An error occurred (ValidationError) when calling the SetDesiredCapacity operation: New SetDesiredCapacity value 5 is above max value 4 for the AutoScalingGroup.
```

Muốn 5 máy thì phải nâng max trước. Max là chốt chặn cuối cùng cho hoá đơn.

#### 6. Instance refresh: deploy từ v1 lên v2

##### 6.1. Tạo launch template version 2

Version mới **dựa trên version 1**, chỉ đổi user data:

```bash
aws ec2 create-launch-template-version --launch-template-name todo-api-lt --source-version 1 --version-description v2 \
  --launch-template-data "{\"UserData\":\"$(base64 -i userdata-v2.sh | tr -d '\n')\"}" \
  --query "LaunchTemplateVersion.[VersionNumber,VersionDescription]" --output text
aws ec2 describe-launch-templates --launch-template-names todo-api-lt \
  --query "LaunchTemplates[0].[DefaultVersionNumber,LatestVersionNumber]" --output text
```

```
2	v2
1	2
```

Default vẫn là 1, latest là 2. ASG dùng `$Latest` nên **máy tạo từ giờ** sẽ là v2. Nhưng **máy đang chạy vẫn là v1**: ASG không tự thay máy chỉ vì template đổi. Đó là việc của instance refresh.

##### 6.2. Chạy instance refresh

```bash
aws autoscaling start-instance-refresh --auto-scaling-group-name todo-api-asg \
  --preferences '{"MinHealthyPercentage":100,"MaxHealthyPercentage":200,"InstanceWarmup":30}' --output text
# rồi mỗi 10 giây: describe-instance-refreshes và version của từng máy
```

```
8f21c2e3-86e8-4fc6-a328-fa0c26155d55
07:50:55 refresh: InProgress 0 2 | ASG: 1 InService;1 InService;2 Pending;2 Pending;
07:51:06 refresh: InProgress 25 2 | ASG: 1 InService;1 InService;2 InService;2 InService;
…
07:52:55 refresh: InProgress 25 2 | ASG: 1 InService;1 InService;2 InService;2 InService;
07:53:06 refresh: InProgress 50 2 | ASG: 1 Terminating;1 Terminating;2 InService;2 InService;
07:53:17 refresh: InProgress 100 2 | ASG: 1 Terminating;1 Terminating;2 InService;2 InService;
…
07:54:01 refresh: InProgress 100 2 | ASG: 2 InService;2 InService;
07:54:12 refresh: Successful 100 0 | ASG: 2 InService;2 InService;
```

Vòng `curl` chạy suốt lúc refresh, đếm version theo từng 30 giây (gộp hai dòng v1/v2 cùng mốc cho gọn):

```
07:50:30 v1 15
07:51:00 v1 17   v2 9
07:51:30 v1 13   v2 13
07:52:00 v1 13   v2 14
07:52:30 v1 14   v2 12
07:53:00 v1 3    v2 24
07:53:30 v2 26
07:54:00 v2 26
…
```

- Với min 100%, max 200%: ASG **tạo cả hai máy v2 trước** (4 máy cùng lúc), chờ chúng healthy, rồi mới xoá hai máy v1. Không lúc nào dưới 2 máy healthy.
- Khoảng **2 phút** v1 và v2 cùng phục vụ (07:51 – 07:53). App phải chịu được việc này: API và database của bản mới phải **tương thích ngược** với bản cũ.
- Máy v2 đã `InService` từ 07:51:06, nhưng tới 07:53:06 ASG mới terminate máy v1, dù `InstanceWarmup` là 30 giây. Khoảng chờ 2 phút này gần bằng **grace period 120 giây**; tôi đoán ASG chờ hết grace period trước khi coi máy mới là healthy, nhưng chưa thấy tài liệu nói rõ.
- Tổng cộng **273 request 200, không có 5xx**. Có **một** request trả 400 không kèm nội dung lúc 07:50:49 (5 giây sau khi bắt đầu, lúc máy v2 còn đang tạo); tôi chưa giải thích được và không lặp lại ở lần chạy bằng Terraform (mục 8).

##### 6.3. Các lựa chọn của instance refresh

Trên console: **ASG → Instance refresh → Start instance refresh**:

![Instance refresh history: 8f21c2e3-86e8-4fc6-a328-fa0c26155d55, Successful; Active instance refresh: No active instance refresh; các nút Start rollback, Cancel instance refresh, Start instance refresh]({{ site.baseurl }}/assets/images/post_241/console-12-refresh-history.jpg)

![Start instance refresh: Instance replacement method: Instance maintenance policy settings applied (Override) với Replacement behavior Launch before terminating, Min healthy percentage 100, Max healthy percentage 200; Instance warmup (gợi ý 120 seconds); Refresh settings: Checkpoints (Enable checkpoints); Bake time (0 tới 48 giờ)]({{ site.baseurl }}/assets/images/post_241/console-13-refresh-settings.jpg)

![CloudWatch alarm: Enable CloudWatch alarms (dừng và báo lỗi khi alarm vượt ngưỡng); Skip matching: Enable skip matching (đã tick: không thay máy đã khớp cấu hình mong muốn)]({{ site.baseurl }}/assets/images/post_241/console-14-refresh-skip-matching.jpg)

![Desired configuration: Update launch template (chọn launch template và version muốn deploy); Choose a set of instance types and purchase options; Rollback settings: Auto rollback (xám): chỉ dùng được khi bắt đầu instance refresh với desired configuration]({{ site.baseurl }}/assets/images/post_241/console-15-refresh-desired-rollback.jpg)

| Lựa chọn | Nghĩa là gì | Lab | Khi nào dùng |
|---|---|---|---|
| **Min / Max healthy percentage** | Lấy từ instance maintenance policy, hoặc ghi đè | 100 / 200 | Min 90%, max 100%: thay từng ít máy, không tạo thêm, rẻ hơn nhưng thiếu máy một lúc |
| **Instance warmup** | Bao lâu sau khi máy mới `InService` thì coi là sẵn sàng | 30 | Bằng thời gian app "ấm" (nạp cache, JIT…) |
| **Checkpoints** | Dừng ở các mốc phần trăm (ví dụ 20%, 50%) để bạn kiểm tra | Tắt | Deploy production theo nấc, như canary |
| **Bake time** | Chờ thêm bao lâu sau khi thay xong (0 tới 48 giờ) mới coi là thành công | | Đi cùng alarm: theo dõi bản mới một lúc |
| **CloudWatch alarms** | Alarm báo động thì refresh dừng và coi là thất bại | | Ví dụ alarm 5xx tăng |
| **Skip matching** | Bỏ qua máy đã đúng cấu hình mong muốn | Console chọn sẵn | Chạy lại refresh bị dừng giữa chừng mà không thay lại máy đã xong |
| **Desired configuration** | Nói rõ launch template và version muốn deploy. Refresh thành công thì ASG tự cập nhật sang cấu hình đó | Không (dùng `$Latest`) | Cần nếu muốn **auto rollback** |
| **Auto rollback** | Refresh thất bại (hoặc alarm báo) thì tự quay về cấu hình cũ | Không | Deploy production |
| **Start rollback** (nút) | Quay về tay trong lúc refresh đang chạy | | |

Cách deploy an toàn hơn cách làm trong lab là tạo version mới, rồi chạy refresh với **desired configuration** chỉ tới version đó, kèm **alarm** và **auto rollback**, thay vì để ASG trỏ `$Latest` (một version lỗi vừa tạo sẽ được dùng ngay khi ASG cần tạo máy, kể cả trước khi bạn chạy refresh).

#### 7. Vài thứ khác của ASG cần biết (không lab)

| Tính năng | Làm gì | Dùng khi |
|---|---|---|
| **Termination policy** | Scale in thì terminate máy nào. Mặc định: chọn AZ đang nhiều máy nhất, trong đó ưu tiên máy dùng launch template/configuration cũ nhất | Đổi sang `OldestInstance`, `NewestInstance`… khi cần |
| **Instance scale-in protection** | Máy được bảo vệ không bị xoá khi scale in | Máy đang chạy job dài |
| **Standby** | Tạm đưa một máy ra khỏi phục vụ (huỷ đăng ký target group) nhưng vẫn giữ trong ASG | Gỡ lỗi, cập nhật một máy |
| **Detach** | Đưa máy ra khỏi ASG hẳn, máy vẫn chạy | Giữ lại máy lỗi để điều tra |
| **Suspend processes** | Tạm dừng từng tiến trình: `Launch`, `Terminate`, `HealthCheck`, `ReplaceUnhealthy`, `AZRebalance`, `AlarmNotification`, `ScheduledActions`, `AddToLoadBalancer`… | Đang sửa health check, đang điều tra sự cố |
| **AZ rebalance** | Số máy giữa các AZ lệch (một AZ hết dung lượng rồi có lại) thì ASG tự cân bằng lại | Mặc định bật |
| **Mixed instances policy** | Một ASG dùng nhiều loại máy, trộn On-Demand và Spot (Bài 15) | Tiết kiệm chi phí |
| **Warm pool** | Giữ sẵn máy đã khởi động (đang stop) để scale out nhanh | Bài 19 |

#### 8. Làm bằng Terraform

Stack mới `infra/asg`. Dùng lại `versions.tf`, `providers.tf`, `data.tf`, `userdata.sh.tftpl` và `security.tf` của Bài 16 (chỉ đổi tên SG thành `todo-asg-alb-sg`, `todo-asg-app-sg`). Không còn `aws_instance` và `aws_lb_target_group_attachment`: ASG lo việc đó.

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
  description = "Phiên bản app ghi vào user data. Đổi giá trị này là Terraform tạo launch template version mới và chạy instance refresh."
  type        = string
  default     = "v1"
}
```

<details markdown="1">
<summary><code>lb.tf</code>: target group, ALB, listener (như Bài 16)</summary>

```hcl
resource "aws_lb_target_group" "api" {
  name                 = "todo-asg-tf-tg"
  port                 = 8000
  protocol             = "HTTP"
  vpc_id               = data.aws_vpc.main.id
  deregistration_delay = 30

  health_check {
    path                = "/health"
    interval            = 10
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

resource "aws_lb" "api" {
  name               = "todo-asg-tf-alb"
  load_balancer_type = "application"
  subnets            = [for s in data.aws_subnet.public : s.id]
  security_groups    = [aws_security_group.alb.id]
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
</details>

`asg.tf`:

```hcl
# Bản mô tả máy: thay cho các tham số của aws_instance ở Bài 16
resource "aws_launch_template" "api" {
  name                   = "todo-api-tf-lt"
  image_id               = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type          = "t4g.micro"
  vpc_security_group_ids = [aws_security_group.app.id]

  user_data = base64encode(templatefile("${path.module}/userdata.sh.tftpl", {
    app_py      = file("${path.module}/../../api/app.py")
    app_version = var.app_version
  }))

  metadata_options {
    http_tokens = "required"
  }

  # Tag cho máy và ổ đĩa do ASG tạo ra
  tag_specifications {
    resource_type = "instance"
    tags          = { Name = "todo-asg-tf-api", Project = "aws-lab" }
  }
  tag_specifications {
    resource_type = "volume"
    tags          = { Project = "aws-lab" }
  }

  # Mỗi lần đổi nội dung là một version mới; version mới thành mặc định
  update_default_version = true
}

resource "aws_autoscaling_group" "api" {
  name                = "todo-api-tf-asg"
  vpc_zone_identifier = [for s in data.aws_subnet.private : s.id]
  target_group_arns   = [aws_lb_target_group.api.arn]

  min_size         = 2
  max_size         = 4
  desired_capacity = 2

  health_check_type         = "ELB"
  health_check_grace_period = 120

  launch_template {
    id      = aws_launch_template.api.id
    version = aws_launch_template.api.latest_version
  }

  # Thay máy: luôn giữ đủ 100% máy khoẻ, được tạm vượt lên 200%
  instance_maintenance_policy {
    min_healthy_percentage = 100
    max_healthy_percentage = 200
  }

  # Launch template đổi version thì Terraform tự chạy instance refresh
  instance_refresh {
    strategy = "Rolling"
    preferences {
      min_healthy_percentage = 100
      max_healthy_percentage = 200
      instance_warmup        = 30
      skip_matching          = true
    }
  }

  tag {
    key                 = "Project"
    value               = "aws-lab"
    propagate_at_launch = true
  }

  lifecycle {
    # Bài 19 để scaling policy đổi desired_capacity; Terraform không kéo về 2
    ignore_changes = [desired_capacity]
  }
}
```

`outputs.tf`:

```hcl
output "api_url" { value = "http://${aws_lb.api.dns_name}" }
output "asg_name" { value = aws_autoscaling_group.api.name }
output "target_group_arn" { value = aws_lb_target_group.api.arn }
output "launch_template_version" { value = aws_launch_template.api.latest_version }
```

| Resource / tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `aws_launch_template.user_data` | Phải là base64, nên bọc `base64encode()` | | |
| `update_default_version` | Version mới thành default | `true` | |
| `launch_template.version = latest_version` | ASG trỏ **số version cụ thể**, không phải `$Latest` | | Nhờ vậy Terraform thấy version đổi và biết phải refresh |
| `instance_refresh` | Khi launch template của ASG đổi, Terraform gọi `StartInstanceRefresh` | Rolling, 100/200 | Thêm `triggers = ["tag"]` để refresh khi tag đổi |
| `tag { propagate_at_launch = true }` | Tag ASG truyền sang máy. `default_tags` của provider **không** tự truyền sang máy ASG tạo | | |
| `ignore_changes = [desired_capacity]` | Terraform không đặt lại desired mỗi lần apply | | Bắt buộc khi có scaling policy (Bài 19) |

Chạy:

```bash
cd infra/asg
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Kết quả apply</summary>

```
Plan: 11 to add, 0 to change, 0 to destroy.
aws_lb_target_group.api: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tf-tg/da0e728cf551e071]
aws_security_group.app: Creation complete after 2s [id=sg-0db0e2396a073df7f]
aws_security_group.alb: Creation complete after 2s [id=sg-0037b2873b163e1cc]
aws_vpc_security_group_ingress_rule.alb_http: Creation complete after 0s [id=sgr-04a30780f4c647504]
aws_vpc_security_group_egress_rule.alb_to_app: Creation complete after 0s [id=sgr-03ed89a39480a6004]
aws_vpc_security_group_egress_rule.app_all: Creation complete after 0s [id=sgr-0d32934505ecf9b9a]
aws_vpc_security_group_ingress_rule.app_from_alb: Creation complete after 0s [id=sgr-02d16f5e3adbc361f]
aws_launch_template.api: Creation complete after 6s [id=lt-05283f89d4c0c1c35]
aws_autoscaling_group.api: Creation complete after 36s [id=todo-api-tf-asg]
aws_lb.api: Creation complete after 2m12s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-asg-tf-alb/dcbf40504ff88327]
aws_lb_listener.http: Creation complete after 0s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-asg-tf-alb/dcbf40504ff88327/7119200697067fa5]
Apply complete! Resources: 11 added, 0 changed, 0 destroyed.

api_url = "http://todo-asg-tf-alb-1882429277.ap-southeast-1.elb.amazonaws.com"
asg_name = "todo-api-tf-asg"
launch_template_version = 1
target_group_arn = "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tf-tg/da0e728cf551e071"
```
</details>

```bash
U=$(terraform output -raw api_url)
for i in $(seq 1 10); do curl -s $U/api/info | jq -r '.version+" "+.host'; done | sort | uniq -c
```

```
   5 v1 ip-10-0-10-51.ap-southeast-1.compute.internal
   5 v1 ip-10-0-11-53.ap-southeast-1.compute.internal
```

**Deploy v2 chỉ bằng một biến**, với vòng `curl` chạy song song:

```bash
terraform apply -var app_version=v2
```

```
  ~ resource "aws_autoscaling_group" "api" {
      ~ launch_template {
          ~ version = "1" -> (known after apply)
  ~ resource "aws_launch_template" "api" {
      ~ default_version                      = 1 -> (known after apply)
      ~ latest_version                       = 1 -> (known after apply)
      ~ user_data                            = "IyEvYmluL2Jhc2gKIyBVc2VyIGRhdGE6IGPDoGkgdG9kbyBBUEkgdGjDoG5oIG3hu5l0IHNlcnZpY2Ugc3lzdGVtZC4gQ2jhuqF5IG3hu5l0IGzh…
Plan: 0 to add, 2 to change, 0 to destroy.
aws_launch_template.api: Modifications complete after 6s [id=lt-05283f89d4c0c1c35]
aws_autoscaling_group.api: Modifications complete after 1s [id=todo-api-tf-asg]
Apply complete! Resources: 0 added, 2 changed, 0 destroyed.
```

```bash
aws autoscaling describe-instance-refreshes --auto-scaling-group-name todo-api-tf-asg --max-records 1 \
  --query "InstanceRefreshes[0].[Status,PercentageComplete]" --output text
```

```
08:01:55 refresh: Pending None
08:02:11 refresh: InProgress 0
…
08:03:28 refresh: InProgress 50
08:04:30 refresh: InProgress 67
08:04:46 refresh: Successful 100
```

- `terraform apply` xong ngay (7 giây): nó chỉ **bắt đầu** refresh, không chờ refresh xong. Muốn biết kết quả thì xem `describe-instance-refreshes` hoặc tab Instance refresh.
- Refresh mất khoảng 3 phút. Vòng `curl`: **352 request, 352 lần 200**; 63 lần v1 rồi 289 lần v2.

#### 9. Kiểm tra: ASG có làm đúng việc

##### 9.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Kích thước, health check | `describe-auto-scaling-groups --query "AutoScalingGroups[0].[MinSize,DesiredCapacity,MaxSize,HealthCheckType,HealthCheckGracePeriod]"` | Min ≥ số AZ; `ELB`; grace period ≥ thời gian khởi động |
| Subnet | `… --query "AutoScalingGroups[0].VPCZoneIdentifier"` | Subnet private ở ít nhất 2 AZ |
| Target group | `… --query "AutoScalingGroups[0].TargetGroupARNs"` | Đúng target group của ALB |
| Version template | `describe-launch-templates --query "LaunchTemplates[0].[DefaultVersionNumber,LatestVersionNumber]"` | Đúng version bạn định deploy |

##### 9.2. Hỏi AWS

| Kiểm tra | Nơi xem | Kết quả đúng |
|---|---|---|
| Máy chia đều AZ | `describe-auto-scaling-groups … Instances[].AvailabilityZone` | Mỗi AZ số máy gần bằng nhau |
| Máy healthy ở cả hai phía | `HealthStatus` trong ASG và `describe-target-health` | `Healthy` và `healthy` |
| Lịch sử tạo/xoá | `describe-scaling-activities`, tab **Activity** | Không có tạo/xoá lặp lại liên tục |
| Instance refresh | `describe-instance-refreshes`, tab **Instance refresh** | `Successful` |

##### 9.3. Thử thật

| Thử | Cách | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| Thay máy hỏng | `aws ec2 terminate-instances` một máy | 1–2 phút sau có máy mới cùng AZ | ASG đang suspend `Launch`/`ReplaceUnhealthy`; hết dung lượng loại máy ở AZ đó |
| App ngừng phục vụ | Health check type ELB, rồi làm app trả lỗi | ASG thay máy | Health check type vẫn là `EC2` |
| Máy mới bị xoá ngay sau khi tạo, lặp lại | Xem Activity | Không xảy ra | Grace period ngắn hơn thời gian app khởi động; health check sai đường dẫn |
| Deploy | Instance refresh + `curl` liên tục | Không có 5xx | Min healthy < 100%; deregistration delay quá ngắn với request dài |

#### Dọn tài nguyên

**Phần CLI** (mục 2–6):

```bash
aws autoscaling delete-auto-scaling-group --auto-scaling-group-name todo-api-asg --force-delete && echo OK
# chờ tới khi describe-auto-scaling-groups trả về rỗng
aws ec2 delete-launch-template --launch-template-name todo-api-lt --query LaunchTemplate.LaunchTemplateName --output text
aws elbv2 delete-load-balancer --load-balancer-arn $ALB && aws elbv2 wait load-balancers-deleted --load-balancer-arns $ALB
aws elbv2 delete-target-group --target-group-arn $TG && echo OK
aws ec2 delete-security-group --group-id $SGAPP --output text
aws ec2 delete-security-group --group-id $SGALB --output text
```

```
OK
07:57:54 ASG gone
todo-api-lt

aws: [ERROR]: An error occurred (ResourceInUse) when calling the DeleteTargetGroup operation: Target group 'arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tg/0bfb9195729aa5bc' is currently in use by a listener or a rule
sg-0f302823c83630bdb	True
sg-0217576ed78002632	True
```

- `--force-delete` xoá ASG **cùng mọi máy của nó**. Không có cờ này thì phải đặt min/desired về 0 và chờ hết máy trước. Mất khoảng 1,5 phút.
- Xoá target group gặp lại lỗi `ResourceInUse` như Bài 16, dù ALB đã xoá xong. Thử lại sau vài giây thì được.

**Stack `infra/asg`**: **giữ lại** cho Bài 19 (scaling policy). Nó tốn khoảng **0,057 USD/giờ** (ALB 0,0252 + hai IPv4 0,01 + hai máy 0,0212). Nếu chưa học tiếp ngay thì `terraform destroy` rồi apply lại khi cần.

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| ASG, launch template, ALB, target group, SG làm bằng CLI | Đã xoá | ALB và máy: có |
| Stack `infra/asg` | Giữ cho Bài 19 | Có, khoảng 0,057 USD/giờ |
| Stack `network` | Giữ | Không |

#### Tóm tắt

- **Launch template** mô tả máy và có version; để trống subnet để ASG tự chọn. Launch configuration là cách cũ, đừng dùng.
- **ASG** giữ số máy bằng desired, trong khoảng min–max, chia đều giữa các AZ, tự đăng ký máy vào target group. ASG miễn phí.
- **Health check EC2** chỉ phát hiện máy hỏng; **ELB** phát hiện được cả khi app ngừng phục vụ. Có ALB thì bật ELB, đặt **grace period** đủ dài cho app khởi động.
- Khi một máy mất, ASG thay nó sau khoảng 1,5–2 phút, ở đúng AZ đang thiếu máy. Vài giây đầu vẫn có request lỗi, như Bài 16.
- Máy đã bị ASG đánh dấu `Unhealthy` **luôn bị thay**. Health check cấu hình sai làm ASG thay hàng loạt máy không có lỗi; **instance maintenance policy** *launch before terminating* và **max** giới hạn thiệt hại.
- **Instance refresh** thay lần lượt máy sang version mới; với min 100%, max 200% thì không thiếu máy và không có request lỗi. Có checkpoint, bake time, alarm, auto rollback, skip matching.
- Với Terraform, ASG trỏ tới `latest_version` của launch template, kèm khối `instance_refresh`, nên chỉ cần đổi một biến là deploy được bản mới.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Máy chạy nhưng app không trả lời, ASG không thay máy" | Health check type đang là **EC2**; đổi sang **ELB** |
| "Máy mới vừa tạo đã bị ASG xoá, lặp lại" | **Health check grace period** quá ngắn |
| "Luôn có ít nhất 2 máy, chịu được mất một AZ" | ASG **min 2**, subnet ở **2+ AZ** |
| "Cập nhật AMI cho toàn bộ máy mà không gián đoạn" | Launch template version mới + **instance refresh** |
| "Scale in thì máy nào bị xoá trước" | Default termination policy: AZ nhiều máy nhất, rồi máy có launch template/configuration cũ nhất |
| "Máy đang xử lý job dài không được bị xoá khi scale in" | **Instance scale-in protection** (hoặc lifecycle hook, Bài 19) |
| "Tạm gỡ một máy ra để sửa mà ASG không tạo máy thay" | Đưa máy vào **Standby** |
| "Sửa launch configuration" | Không sửa được; tạo mới, tốt hơn là chuyển sang **launch template** |
| "ASG tốn tiền gì" | ASG miễn phí; trả tiền EC2, EBS, ALB |
| "Đang điều tra sự cố, không muốn ASG thay máy" | **Suspend** tiến trình `ReplaceUnhealthy` / `HealthCheck`, hoặc detach máy |

#### Câu hỏi ôn tập

**Câu 1.** Một API chạy sau ALB trong ASG. Khi app bị treo (process còn, không trả lời HTTP), ALB ngừng gửi request cho máy đó nhưng ASG không bao giờ thay máy. Nguyên nhân?

- A. Grace period quá dài.
- B. Health check type của ASG là EC2.
- C. Target group thiếu deregistration delay.
- D. Max size quá nhỏ.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Health check EC2 chỉ xem máy còn chạy và status check của EC2; app treo thì máy vẫn "healthy". Bật health check type **ELB** để ASG dùng kết quả của target group.
</details>

**Câu 2.** Sau khi bật health check ELB, các máy mới cứ bị xoá sau khoảng 1 phút và ASG tạo máy khác, lặp mãi. App cần khoảng 4 phút để khởi động. Sửa thế nào?

- A. Tăng health check grace period lên khoảng 300 giây.
- B. Đổi health check về EC2.
- C. Tăng max size.
- D. Bật cross-zone load balancing.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Grace period phải dài hơn thời gian khởi động để ASG chưa xét health check khi app chưa kịp chạy. B làm mất khả năng phát hiện app ngừng phục vụ.
 C, D không liên quan.
</details>

**Câu 3.** Công ty cần cập nhật AMI mới (đã vá bảo mật) cho 20 máy trong một ASG, không được giảm dưới 20 máy healthy lúc nào. Cách đơn giản nhất?

- A. Sửa launch configuration đang dùng.
- B. Tạo launch template version mới với AMI mới, chạy instance refresh với min healthy 100%.
- C. Terminate từng máy bằng tay.
- D. Tạo ASG mới và xoá ASG cũ.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Instance refresh thay lần lượt; min healthy 100% buộc ASG tạo máy mới trước rồi mới terminate máy cũ (cần max healthy > 100%). A: launch configuration không sửa được. C, D làm được nhưng thủ công và dễ thiếu máy.
</details>

**Câu 4.** Một ASG trải trên 3 AZ, mỗi AZ có 2, 2 và 3 máy (cùng launch template). ASG cần scale in một máy. Với termination policy mặc định, máy nào bị xoá?

- A. Máy mới nhất trong cả nhóm.
- B. Một máy ở AZ có 3 máy.
- C. Một máy ngẫu nhiên.
- D. Máy có CPU thấp nhất.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mặc định, ASG trước hết chọn AZ đang có nhiều máy nhất để giữ cân bằng, rồi mới xét launch template cũ nhất và các tiêu chí khác trong AZ đó.
</details>

**Câu 5.** Một kỹ sư sửa health check path của target group sai trong 5 phút rồi sửa lại. ASG dùng health check ELB. Điều gì có thể đã xảy ra?

- A. Không có gì, vì ALB fail open khi mọi target unhealthy.
- B. ASG đánh dấu các máy Unhealthy và thay chúng; máy đã bị đánh dấu vẫn bị thay dù health check đã đúng trở lại.
- C. ASG tự giảm desired về 0.
- D. ALB tự xoá target group.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đúng như mục 5.2: ALB fail open nên người dùng gần như không thấy lỗi, nhưng ASG vẫn đánh dấu và thay máy. Máy đã bị đánh dấu `Unhealthy` không tự trở lại healthy. A chỉ đúng về phía người dùng, không đúng về phía ASG.
</details>

Bài 19 cho ASG tự tăng giảm theo tải: **target tracking** theo số request mỗi máy (ta sẽ tạo tải thật bằng
 `curl`), **step scaling**, **scheduled scaling**, **predictive scaling**; thêm **lifecycle hook** để chạy việc trước khi máy vào phục vụ hay trước khi bị xoá, và **warm pool** để scale out nhanh hơn.
