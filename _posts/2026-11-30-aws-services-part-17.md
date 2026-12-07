---
layout: post
title:  "240. AWS cho backend developer (Bài 11: EC2 Auto Scaling – tự thay máy hỏng, tự thêm máy khi tải tăng)."
date:   2026-11-30 05:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 11
---
[Bài trước]({{ site.baseurl }}/aws-services-part-2/) đặt hai máy todo API sau ALB. Hai máy đó do bạn tạo bằng tay: một máy chết thì không ai thay, tải tăng gấp mười thì vẫn chỉ hai máy. Bài này giao việc đó cho **EC2 Auto Scaling**: một nhóm máy tạo từ cùng một bản mẫu, tự thay máy hỏng, tự thêm máy khi tải tăng và bớt máy khi tải giảm. Bạn sẽ tự tay terminate một máy để xem nó được thay, và bắn tải vào ALB để xem nhóm tự nở ra.

> **Trong bài này**
> - Bạn sẽ làm được: tạo launch template, tạo Auto Scaling group (ASG) trải trên hai private subnet và tự đăng ký vào target group của bài 10, đặt chính sách target tracking, rồi kiểm chứng hai việc: tự phục hồi khi một máy chết và tự scale-out khi tải tăng. Làm bằng console trước, rồi bằng CLI.
> - Lab: 40 phút với console, thêm 15 phút nếu làm cả cách CLI, cộng khoảng 10 phút chờ cho phần thử tải. Chi phí: Auto Scaling miễn phí; bạn trả cho máy nó tạo (2 máy t3.micro, lúc thử tải lên 4 máy trong vài phút) cộng ALB của bài 10, tổng khoảng **0,07–0,10 USD mỗi giờ**.
> - Đề thi: SAA-C03 D2 (tự phục hồi, nhiều AZ), D3 (co giãn theo tải), D4 (chạy đúng số máy cần), DVA-C03 D4 (theo dõi và tối ưu).

#### Là gì và giải quyết vấn đề gì

Với VPS, tải tăng thì bạn nâng cấu hình hoặc thêm máy bằng tay; máy treo lúc 3 giờ sáng thì chờ bạn dậy. **EC2 Auto Scaling** quản lý một **Auto Scaling group** (ASG) và làm hai việc:

1. **Giữ đúng số máy mong muốn** (desired capacity). Máy nào chết, hoặc bị ALB báo không khoẻ, ASG terminate nó và tạo máy mới thay. Việc này có ích ngay cả khi tải không bao giờ đổi.
2. **Đổi số máy mong muốn theo tải**, dựa trên metric CloudWatch, theo lịch, hoặc theo dự báo.

Điều kiện tiên quyết: máy phải **thay được**. Mọi thứ để dựng máy nằm trong launch template (AMI, user data), dữ liệu nằm ngoài máy. Bài 10 đã cho thấy hai máy giữ hai danh sách todo khác nhau; với ASG, máy còn bị xoá và tạo mới bất cứ lúc nào, nên dữ liệu trên đĩa máy sẽ mất. Lab vẫn để todo trên đĩa cho đơn giản; series chuyển dữ liệu sang RDS ở bài 16.

![Sơ đồ: metric CloudWatch kích hoạt alarm, alarm chạy scaling policy, policy đổi desired của ASG trong khoảng min..max; ASG tạo máy từ launch template và đăng ký máy vào target group; máy không khoẻ bị thay]({{ site.baseurl }}/assets/images/post_240/asg-loop.svg)

#### Khái niệm cần nhớ

- **Launch template**: bản mẫu của một máy: AMI, loại máy, Security Group, IAM instance profile, user data, metadata options, tag. Có **version**: mỗi lần sửa là một version mới; ASG trỏ tới <mark>$Default</mark>, <mark>$Latest</mark> hoặc một số cụ thể. (**Launch configuration** là kiểu cũ, không có version, AWS không còn khuyến nghị.)
- **Min, max, desired**: ASG luôn cố giữ số máy đang chạy bằng **desired**. Scaling policy đổi desired nhưng không bao giờ ra ngoài khoảng **min..max**.
- **Nhiều AZ**: bạn chọn subnet ở nhiều AZ, ASG chia đều máy giữa các AZ. Một AZ sự cố, ASG tạo bù ở AZ còn lại.
- **Health check**: luôn có **EC2 health check** (máy stopped, terminated, hỏng phần cứng). Bật thêm **ELB health check** để máy bị ALB báo unhealthy (app treo dù máy vẫn chạy) cũng bị thay. **Health check grace period**: thời gian chờ sau khi máy khởi động mới bắt đầu tính health check, để user data kịp cài app.
- **Scaling policy**:
  - **Target tracking**: giữ một metric quanh mục tiêu, ví dụ CPU trung bình 50%, hoặc số request mỗi target là 100 mỗi phút. AWS tự tạo hai CloudWatch alarm (cao và thấp) và tự tính cần bao nhiêu máy. Đây là lựa chọn mặc định nên dùng.
  - **Step scaling**: bạn tự tạo alarm và tự định nghĩa bậc, ví dụ vượt 60% thêm 1 máy, vượt 80% thêm 3 máy.
  - **Simple scaling**: một alarm, một hành động, rồi chờ hết **cooldown** (mặc định 300 giây). Kiểu cũ.
  - **Scheduled**: đổi min/max/desired theo lịch, ví dụ 8 giờ sáng thứ hai lên 6 máy.
  - **Predictive**: học chu kỳ tải từ lịch sử để tạo máy **trước** khi tải tới.
- **Instance warmup**: số giây sau khi máy mới vào nhóm mà metric của nó chưa được tính, tránh việc máy đang khởi động (CPU cao, chưa nhận request) làm policy thêm máy thừa.
- **Termination policy** khi scale-in: mặc định chọn AZ đang đông máy nhất, rồi trong AZ đó ưu tiên máy dùng launch template cũ nhất. Có thể bật **scale-in protection** cho máy đang làm việc quan trọng.
- **Lifecycle hook**: tạm dừng máy ở trạng thái <mark>Pending:Wait</mark> hoặc <mark>Terminating:Wait</mark> để chạy việc riêng (tải cấu hình, đẩy log ra ngoài) trước khi máy vào nhóm hoặc bị xoá.
- **Instance refresh**: thay dần toàn bộ máy sang launch template version mới, giữ một tỷ lệ máy khoẻ tối thiểu. Đây là cách deploy đơn giản khi app nằm trong AMI hoặc user data.

#### Khi nào dùng, khi nào không

| Tình huống | Gợi ý |
|---|---|
| Web/API stateless đứng sau ALB, tải biến động | Rất hợp |
| Muốn tự phục hồi: luôn có đủ N máy | Hợp, kể cả khi tải ổn định (min = max = desired = N) |
| Tải có chu kỳ rõ (giờ hành chính, cuối tuần) | Scheduled hoặc predictive scaling |
| Ứng dụng giữ trạng thái trên đĩa của máy | Tách trạng thái ra ngoài trước |
| Chạy container | ECS Service Auto Scaling (bài 26) |
| Một máy duy nhất, ít quan trọng | ASG min = max = 1 vẫn có ích để tự thay máy chết |

#### Chi phí

**Bản thân Auto Scaling không tính phí.** Bạn trả cho máy EC2, ổ EBS và các thứ khác nó tạo. Alarm do target tracking tự tạo cũng không tính phí. Lợi ích tài chính đến từ việc chạy đúng số máy cần: ban đêm 2 máy, giờ cao điểm 10 máy. ASG còn trộn được On-Demand với **Spot** trong cùng nhóm (mixed instances policy) để giảm giá cho phần tải chịu được gián đoạn.

Lab: hai máy t3.micro như bài 10, lên bốn máy trong lúc thử tải khoảng 5 phút, cộng ALB. Đơn giá EC2 xem ở bài 8, ALB ở bài 10.

#### Lab: Auto Scaling group cho todo API

Mục tiêu: launch template <mark>todo-lt</mark> mô tả đúng máy <mark>todo-app</mark> của bài 10; ASG <mark>todo-asg</mark> với min 2, desired 2, max 4 ở hai private subnet, tự đăng ký vào <mark>todo-tg</mark>, dùng ELB health check; policy target tracking <mark>cpu-50</mark>. Sau đó bỏ hai máy tạo tay của bài 10, để mọi máy sau ALB đều do ASG quản lý.

Cần sẵn từ bài 10: VPC, <mark>todo-app-sg</mark>, ALB <mark>todo-alb</mark>, target group <mark>todo-tg</mark>, file <mark>~/aws-lab/ec2/user-data-private.sh</mark>, <mark>~/aws-lab/vpc/ids.env</mark> và <mark>~/aws-lab/alb/ids.env</mark>.

**Chỉ làm một cách**: tên <mark>todo-lt</mark> và <mark>todo-asg</mark> là duy nhất. Muốn làm cả hai thì xoá ASG và launch template (phần dọn cuối bài) rồi làm cách kia.

##### Cách 1: Console

**Bước 1: launch template.** EC2 console → **Launch Templates** → **Create launch template**.

- **Launch template name**: <mark>todo-lt</mark>. **Template version description**: <mark>v1: Ubuntu 26.04, todo API port 8000</mark>.
- Tick **Auto Scaling guidance** (<mark>Provide guidance to help me set up a template that I can use with EC2 Auto Scaling</mark>): console sẽ đánh dấu những ô ASG cần.
- **Template tags**: <mark>Project</mark> = <mark>aws-lab</mark> (tag của chính template).

![Create launch template: tên todo-lt, mô tả version v1, tick Auto Scaling guidance, template tag Project aws-lab]({{ site.baseurl }}/assets/images/post_240/console-01-lt-name.jpg)

- **Application and OS Images**: **Quick Start** → **Ubuntu** → <mark>Ubuntu Server 26.04 LTS (HVM), SSD Volume Type</mark>, <mark>64-bit (x86)</mark>, giống bài 8.

![Chọn AMI Ubuntu Server 26.04 LTS, 64-bit x86, nhà cung cấp đã xác minh]({{ site.baseurl }}/assets/images/post_240/console-02-lt-ami.jpg)

- **Instance type**: <mark>t3.micro</mark>. **Key pair**: <mark>Don't include in launch template</mark>.
- **Network settings**: **Subnet** để <mark>Don't include in launch template</mark>: ASG sẽ tự chọn subnet. **Firewall**: <mark>Select existing security group</mark> → <mark>todo-app-sg</mark>.

![Network settings: subnet Don't include in launch template, chọn security group có sẵn todo-app-sg]({{ site.baseurl }}/assets/images/post_240/console-03-lt-network.jpg)

- **Storage**: để mặc định.
- **Resource tags**: <mark>Project</mark> = <mark>aws-lab</mark>, **Resource types** chọn <mark>Instances</mark> và <mark>Volumes</mark>. Đây là tag gắn lên máy và ổ đĩa được tạo từ template, khác với template tag ở trên.

![Resource tags: Project aws-lab cho Instances và Volumes; Advanced details: IAM instance profile Don't include]({{ site.baseurl }}/assets/images/post_240/console-04-lt-tags.jpg)

- **Advanced details**: **IAM instance profile** <mark>Don't include in launch template</mark>; **Credit specification** <mark>Standard</mark>; **Metadata version** <mark>V2 only (token required)</mark>; **User data**: dán toàn bộ nội dung <mark>~/aws-lab/ec2/user-data-private.sh</mark>.

Bấm **Create launch template**.

![Success: Successfully created todo-lt, kèm các bước tiếp theo như Create Auto Scaling group]({{ site.baseurl }}/assets/images/post_240/console-05-lt-created.jpg)

**Bước 2: giảm deregistration delay.** Mở **Target Groups** → <mark>todo-tg</mark> → tab **Attributes** → **Edit** → **Deregistration delay** đổi từ <mark>300</mark> thành <mark>30</mark> giây → **Save changes**. Mặc định 300 giây làm mỗi lần ASG bỏ máy phải chờ 5 phút; API của lab không có request nào dài quá vài mili giây.

**Bước 3: tạo ASG, chọn template.** **Auto Scaling Groups** → **Create Auto Scaling group**. **Auto Scaling group name**: <mark>todo-asg</mark>. **Launch template**: <mark>todo-lt</mark>, **Version** <mark>Default (1)</mark>. Chọn <mark>Default</mark> thay vì một số cụ thể: sau này đổi default version của template là ASG dùng version mới cho máy tạo sau đó.

![Choose launch template: tên todo-asg, launch template todo-lt, version Default (1)]({{ site.baseurl }}/assets/images/post_240/console-06-asg-lt.jpg)

**Bước 4: mạng.** **VPC**: <mark>todo-vpc</mark>. **Availability Zones and subnets**: chọn hai subnet **private** (<mark>todo-subnet-private1-ap-southeast-1a</mark>, <mark>todo-subnet-private2-ap-southeast-1b</mark>). **Availability Zone distribution** để <mark>Balanced best effort</mark>: chia đều, nhưng nếu một AZ tạo máy lỗi thì tạo ở AZ khác.

![Network: VPC todo-vpc, hai private subnet 10.0.10.0/24 và 10.0.11.0/24, AZ distribution Balanced best effort]({{ site.baseurl }}/assets/images/post_240/console-07-asg-subnets.jpg)

**Bước 5: gắn vào target group và health check.** **Load balancing**: <mark>Attach to an existing load balancer</mark> → <mark>Choose from your load balancer target groups</mark> → <mark>todo-tg | HTTP</mark>.

![Attach to an existing load balancer: chọn target group todo-tg của Application Load Balancer todo-alb]({{ site.baseurl }}/assets/images/post_240/console-08-asg-tg.jpg)

**Health checks**: tick <mark>Turn on Elastic Load Balancing health checks</mark>. **Health check grace period**: <mark>120</mark> giây. User data của lab chạy xong trong khoảng một phút; grace period ngắn hơn thời gian khởi động thì ASG sẽ thay máy mới liên tục vì tưởng nó hỏng.

![Health checks: EC2 health checks luôn bật, tick Turn on Elastic Load Balancing health checks, grace period 120 giây]({{ site.baseurl }}/assets/images/post_240/console-09-asg-health.jpg)

**Bước 6: số máy và scaling.** **Desired capacity** <mark>2</mark>, **Min desired capacity** <mark>2</mark>, **Max desired capacity** <mark>4</mark>. **Automatic scaling**: <mark>Target tracking scaling policy</mark>, **Scaling policy name** <mark>cpu-50</mark>.

![Desired capacity 2, min 2, max 4, chọn Target tracking scaling policy]({{ site.baseurl }}/assets/images/post_240/console-10-asg-size.jpg)

**Metric type** có sẵn các lựa chọn: CPU trung bình, CPU trung bình theo chu kỳ 10 giây, mạng vào, mạng ra, số request ALB mỗi target, hoặc metric CloudWatch tuỳ chọn.

![Danh sách metric type: Average CPU utilization, Average CPU utilization (10-second), Average network in, Average network out, Application Load Balancer request count per target, Custom CloudWatch metric]({{ site.baseurl }}/assets/images/post_240/console-11-asg-metric-types.jpg)

Chọn <mark>Average CPU utilization</mark>, **Target value** <mark>50</mark>, **Instance warmup** <mark>120</mark> giây. Không tick **Disable scale in**: để policy bớt máy được khi tải giảm. **Instance maintenance policy** để mặc định.

![Target tracking: metric Average CPU utilization, target value 50, instance warmup 120 giây]({{ site.baseurl }}/assets/images/post_240/console-12-asg-policy.jpg)

**Bước 7: tag.** Bỏ qua **Add notifications**. **Add tags**: <mark>Name</mark> = <mark>todo-asg</mark> và <mark>Project</mark> = <mark>aws-lab</mark>, giữ tick **Tag new instances** để máy mới mang tag này (cột Name trong danh sách máy sẽ hiện <mark>todo-asg</mark>).

![Add tags: Name todo-asg và Project aws-lab, tick Tag new instances]({{ site.baseurl }}/assets/images/post_240/console-13-asg-tags.jpg)

**Review** → **Create Auto Scaling group**. Danh sách hiện <mark>todo-asg</mark> với trạng thái <mark>Updating capacity</mark>: ASG đang tạo hai máy.

![Danh sách Auto Scaling groups: todo-asg Updating capacity, launch template todo-lt Version Default]({{ site.baseurl }}/assets/images/post_240/console-14-asg-updating.jpg)

**Bước 8: kiểm tra.** Bấm vào <mark>todo-asg</mark>. Tab **Details** tóm tắt: desired 2, giới hạn 2–4, launch template, ngày tạo.

![todo-asg Capacity overview: desired 2, scaling limits 2-4, At desired capacity; launch template todo-lt, AMI, t3.micro]({{ site.baseurl }}/assets/images/post_240/console-15-asg-details.jpg)

Tab **Instance management**: hai máy, mỗi AZ một máy, <mark>InService</mark>, <mark>Healthy</mark>.

![Instance management: hai máy t3.micro InService ở apse1-az1 và apse1-az2, launch template todo-lt]({{ site.baseurl }}/assets/images/post_240/console-16-asg-instances.jpg)

Tab **Automatic scaling** hiện policy <mark>cpu-50</mark>: giữ CPU trung bình ở 50, máy mới cần 120 giây khởi động trước khi tính vào metric.

![Dynamic scaling policies: cpu-50, target tracking, giữ Average CPU utilization ở 50, warmup 120 giây, scale in Enabled]({{ site.baseurl }}/assets/images/post_240/console-18-asg-policy-created.jpg)

Mở <mark>todo-tg</mark> → **Targets**: giờ có bốn máy, hai máy tạo tay của bài 10 và hai máy của ASG. Lần chạy của tác giả, máy ASG đi từ <mark>initial</mark> qua <mark>unhealthy</mark> (app chưa chạy xong) rồi <mark>healthy</mark> sau khoảng 80 giây. Nhờ grace period 120 giây, ASG không thay chúng trong lúc đó.

**Bước 9: bỏ hai máy tạo tay.** Ở **Targets** của <mark>todo-tg</mark>, tick hai máy tên <mark>todo-app</mark> → **Deregister**. Chúng chuyển sang <mark>draining</mark> trong thời gian deregistration delay rồi biến mất khỏi danh sách. Sau đó **Instances** → chọn hai máy <mark>todo-app</mark> → **Instance state** → **Terminate (delete) instance**.

Sang **Bước chung**.

##### Cách 2: CLI

**Bước 1: launch template.** Dữ liệu của template là một JSON; user data phải mã hoá base64.

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/vpc/ids.env
source ~/aws-lab/alb/ids.env
cd ~/aws-lab/ec2
aws ec2 create-launch-template --launch-template-name todo-lt \
  --version-description "v1: Ubuntu 26.04, todo API port 8000" \
  --tag-specifications 'ResourceType=launch-template,Tags=[{Key=Project,Value=aws-lab}]' \
  --launch-template-data "{
    \"ImageId\": \"resolve:ssm:/aws/service/canonical/ubuntu/server/26.04/stable/current/amd64/hvm/ebs-gp3/ami-id\",
    \"InstanceType\": \"t3.micro\",
    \"SecurityGroupIds\": [\"$APP_SG\"],
    \"MetadataOptions\": {\"HttpTokens\": \"required\", \"HttpEndpoint\": \"enabled\"},
    \"CreditSpecification\": {\"CpuCredits\": \"standard\"},
    \"UserData\": \"$(base64 < user-data-private.sh | tr -d '\n')\",
    \"TagSpecifications\": [
      {\"ResourceType\": \"instance\", \"Tags\": [{\"Key\": \"Project\", \"Value\": \"aws-lab\"}]},
      {\"ResourceType\": \"volume\",   \"Tags\": [{\"Key\": \"Project\", \"Value\": \"aws-lab\"}]}
    ]
  }" \
  --query "LaunchTemplate.[LaunchTemplateId,LatestVersionNumber]" --output text
```

```
lt-0abc1234def567890	1
```

<mark>resolve:ssm:...</mark> trong template được tra **mỗi lần ASG tạo máy**, nên máy mới luôn dùng AMI Ubuntu mới nhất. Tiện cho lab; hệ thống thật thường ghim một AMI ID cụ thể để mọi máy giống hệt nhau, rồi đổi bằng version mới của template.

**Bước 2: deregistration delay 30 giây.**

```bash
aws elbv2 modify-target-group-attributes --target-group-arn $TG_ARN \
  --attributes Key=deregistration_delay.timeout_seconds,Value=30 \
  --query "Attributes[?Key=='deregistration_delay.timeout_seconds'].Value" --output text
```

```
30
```

**Bước 3: ASG và policy.**

```bash
aws autoscaling create-auto-scaling-group --auto-scaling-group-name todo-asg \
  --launch-template LaunchTemplateName=todo-lt,Version='$Default' \
  --min-size 2 --max-size 4 --desired-capacity 2 \
  --vpc-zone-identifier "$PRIV_A,$PRIV_B" \
  --target-group-arns $TG_ARN \
  --health-check-type ELB --health-check-grace-period 120 \
  --tags Key=Name,Value=todo-asg,PropagateAtLaunch=true Key=Project,Value=aws-lab,PropagateAtLaunch=true

aws autoscaling put-scaling-policy --auto-scaling-group-name todo-asg \
  --policy-name cpu-50 --policy-type TargetTrackingScaling \
  --estimated-instance-warmup 120 \
  --target-tracking-configuration '{
    "PredefinedMetricSpecification": {"PredefinedMetricType": "ASGAverageCPUUtilization"},
    "TargetValue": 50
  }' \
  --query "Alarms[].AlarmName" --output text
```

```
TargetTracking-todo-asg-AlarmHigh-173b48e5-b4a2-4b14-9936-a20fea67a34e	TargetTracking-todo-asg-AlarmLow-e8658d4c-f2a7-48bb-86ce-f43fbe5ad6b6
```

- <mark>Version='$Default'</mark>: nháy đơn để shell không hiểu <mark>$Default</mark> là biến.
- <mark>--vpc-zone-identifier</mark>: danh sách subnet cách nhau bằng dấu phẩy; AZ suy ra từ subnet.
- <mark>PropagateAtLaunch=true</mark>: tag của nhóm được gắn lên mọi máy mới.
- <mark>create-auto-scaling-group</mark> thành công thì không in gì. <mark>put-scaling-policy</mark> in tên hai alarm mà AWS tự tạo. Đừng sửa hay xoá hai alarm này bằng tay; xoá policy thì chúng tự mất.

Xem hai alarm được đặt thế nào:

```bash
aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-todo-asg \
  --query "MetricAlarms[].[MetricName,ComparisonOperator,Threshold,Period,EvaluationPeriods,StateValue]" --output table
```

```
------------------------------------------------------------------------
|                            DescribeAlarms                            |
+----------------+------------------------+-------+-----+-----+--------+
|  CPUUtilization|  GreaterThanThreshold  |  50.0 |  60 |  3  |  OK    |
|  CPUUtilization|  LessThanThreshold     |  35.0 |  60 |  15 |  ALARM |
+----------------+------------------------+-------+-----+-----+--------+
```

Alarm cao cần **3 phút** liên tiếp CPU trên 50% mới thêm máy; alarm thấp cần **15 phút** liên tiếp CPU dưới 35% mới bớt máy. Thêm máy nhanh, bớt máy thận trọng: đó là thiết kế có chủ ý. Alarm thấp đang <mark>ALARM</mark> vì máy rảnh, nhưng desired đã bằng min nên không có gì xảy ra.

**Bước 4: bỏ hai máy tạo tay của bài 10.**

```bash
OLD=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values=todo-app Name=instance-state-name,Values=running \
  --query "Reservations[].Instances[].InstanceId" --output text)
aws elbv2 deregister-targets --target-group-arn $TG_ARN --targets $(for i in $OLD; do printf 'Id=%s ' $i; done)
aws ec2 terminate-instances --instance-ids $OLD --query "TerminatingInstances[].CurrentState.Name" --output text
```

##### Bước chung cho cả hai cách: ASG có làm đúng việc của nó không?

**Kiểm tra nhóm và target group.**

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/alb/ids.env
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
  --query "AutoScalingGroups[0].Instances[].[InstanceId,AvailabilityZone,LifecycleState,HealthStatus]" --output table
aws elbv2 describe-target-health --target-group-arn $TG_ARN \
  --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output text
```

```
--------------------------------------------------------------------
|                     DescribeAutoScalingGroups                    |
+----------------------+-------------------+------------+----------+
|  i-0abc1234def5100a1 |  ap-southeast-1a  |  InService |  Healthy |
|  i-0abc1234def5100b1 |  ap-southeast-1b  |  InService |  Healthy |
+----------------------+-------------------+------------+----------+
i-0abc1234def5100a1	healthy
i-0abc1234def5100b1	healthy
```

Nếu vừa deregister hai máy cũ, chúng còn hiện <mark>draining</mark> thêm 30 giây. Gọi lại API qua ALB như bài 10 (<mark>curl http://$ALB_DNS/health</mark>) để chắc chắn mọi thứ vẫn chạy.

**Thử 1: tự phục hồi.** Terminate một máy của ASG như thể nó vừa chết, rồi theo dõi:

```bash
VICTIM=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
  --query "AutoScalingGroups[0].Instances[0].InstanceId" --output text)
date -u +%T
aws ec2 terminate-instances --instance-ids $VICTIM \
  --query "TerminatingInstances[0].[InstanceId,CurrentState.Name]" --output text
for i in $(seq 1 12); do
  echo "$(date -u +%T) $(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
    --query "AutoScalingGroups[0].Instances[].[InstanceId,LifecycleState,HealthStatus]" --output text | tr '\n' ' ')"
  sleep 15
done
```

Output lần chạy của tác giả (cắt bớt các dòng giống nhau ở giữa):

```
12:44:25
i-0abc1234def5200a1	shutting-down
12:44:26 i-0abc1234def5200a1	InService	Healthy i-0abc1234def5200b1	InService	Healthy
12:44:42 i-0abc1234def5200a1	InService	Healthy i-0abc1234def5200b1	InService	Healthy
...
12:46:17 i-0abc1234def5200a1	InService	Healthy i-0abc1234def5200b1	InService	Healthy
12:46:33 i-0abc1234def5200a1	Terminating	Unhealthy i-0abc1234def5200b1	InService	Healthy
12:46:49 i-0abc1234def5200a3	InService	Healthy i-0abc1234def5200a1	Terminating	Unhealthy i-0abc1234def5200b1	InService	Healthy
```

Máy đã bị terminate nhưng ASG vẫn ghi nó <mark>InService</mark>, <mark>Healthy</mark> gần **hai phút**: ASG kiểm tra sức khoẻ theo chu kỳ, không phản ứng tức thì. Khi phát hiện, nó đánh dấu máy <mark>Unhealthy</mark>, chờ ALB drain, và tạo máy thay ngay. Trong lúc đó máy còn lại vẫn phục vụ, ALB đã tự rút máy chết khỏi vòng chia (health check của ALB chỉ cần 20 giây). Tab **Activity** của ASG ghi lại lý do từng việc:

![Activity history: máy bị đưa ra khỏi nhóm vì EC2 health check báo đã terminated, máy mới được tạo để thay máy không khoẻ; bên dưới là hai lần tạo máy lúc tạo nhóm]({{ site.baseurl }}/assets/images/post_240/console-17-asg-activity.jpg)

Bằng CLI:

```bash
aws autoscaling describe-scaling-activities --auto-scaling-group-name todo-asg --max-items 2 \
  --query "Activities[].[StatusCode,Cause]" --output text
```

```
Successful	At 2026-12-07T12:46:34Z an instance was launched in response to an unhealthy instance needing to be replaced.
WaitingForELBConnectionDraining	At 2026-12-07T12:46:33Z an instance was taken out of service in response to an EC2 health check indicating it has been terminated or stopped.
```

**Thử 2: tự thêm máy khi tải tăng.** API của lab rất nhẹ; curl từ một laptop khó đẩy CPU của máy lên 50%. Ta thêm một policy thứ hai theo **số request mỗi target**: giữ mức 100 request mỗi phút cho mỗi máy. Metric này cần **resource label** ghép từ phần cuối ARN của ALB và target group:

```bash
LABEL="$(echo $ALB_ARN | cut -d/ -f2-4)/$(echo $TG_ARN | cut -d: -f6)"
echo $LABEL
aws autoscaling put-scaling-policy --auto-scaling-group-name todo-asg \
  --policy-name req-100 --policy-type TargetTrackingScaling \
  --estimated-instance-warmup 120 \
  --target-tracking-configuration "{
    \"PredefinedMetricSpecification\": {
      \"PredefinedMetricType\": \"ALBRequestCountPerTarget\",
      \"ResourceLabel\": \"$LABEL\"
    },
    \"TargetValue\": 100
  }" \
  --query "Alarms[].AlarmName" --output text
```

```
app/todo-alb/0abc1234def56789/targetgroup/todo-tg/0abc1234def56789
TargetTracking-todo-asg-AlarmHigh-8768c066-2d79-4932-b1ab-f3495cc3d40a	TargetTracking-todo-asg-AlarmLow-be592c51-8956-4f34-9d29-d4abb1aa57aa
```

Khi ASG có nhiều policy, nó **thêm máy theo policy đòi nhiều máy nhất**, và chỉ bớt máy khi mọi policy đều đồng ý.

Mở một tab terminal thứ hai và bắn tải 7 phút, mỗi lượt 8 request song song:

```bash
source ~/aws-lab/alb/ids.env
END=$(( $(date +%s) + 420 )); N=0
while [ $(date +%s) -lt $END ]; do
  for j in 1 2 3 4 5 6 7 8; do curl -s -o /dev/null http://$ALB_DNS/todos & done; wait; N=$((N+8))
done
echo "sent $N requests, ended $(date -u +%T)"
```

```
sent 18528 requests, ended 13:04:12
```

Trong lúc đó, ở tab đầu tiên theo dõi desired capacity và alarm cao của <mark>req-100</mark> (thay tên alarm bằng tên của bạn):

```bash
for i in $(seq 1 16); do
  D=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
    --query "AutoScalingGroups[0].DesiredCapacity" --output text)
  A=$(aws cloudwatch describe-alarms --alarm-names TargetTracking-todo-asg-AlarmHigh-8768c066-2d79-4932-b1ab-f3495cc3d40a \
    --query "MetricAlarms[0].StateValue" --output text)
  echo "$(date -u +%T) desired=$D high=$A"; [ "$D" != "2" ] && break; sleep 20
done
```

```
12:58:47 desired=2 high=OK
12:59:08 desired=2 high=OK
...
13:02:37 desired=2 high=OK
13:02:58 desired=4 high=ALARM
```

Tải bắt đầu lúc 12:57:13, alarm chuyển <mark>ALARM</mark> lúc 13:02:56, gần **6 phút** sau. Metric của ALB về CloudWatch theo từng phút và có độ trễ, rồi alarm cần 3 phút liên tiếp vượt ngưỡng. Auto Scaling không cứu được một cú tăng tải trong vài giây; nó dành cho tải tăng trong vài phút trở lên. Muốn đón đầu thì dùng scheduled hoặc predictive scaling.

Xem metric và kết quả:

```bash
TGD=$(echo $TG_ARN | cut -d: -f6); LBD=$(echo $ALB_ARN | cut -d/ -f2-4)
aws cloudwatch get-metric-statistics --namespace AWS/ApplicationELB --metric-name RequestCountPerTarget \
  --dimensions Name=TargetGroup,Value=$TGD Name=LoadBalancer,Value=$LBD \
  --start-time $(date -u -v-9M +%FT%TZ) --end-time $(date -u +%FT%TZ) --period 60 --statistics Sum \
  --query "sort_by(Datapoints,&Timestamp)[].[Timestamp,Sum]" --output text
aws autoscaling describe-scaling-activities --auto-scaling-group-name todo-asg --max-items 1 \
  --query "Activities[].Cause" --output text
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
  --query "AutoScalingGroups[0].Instances[].[InstanceId,AvailabilityZone,LifecycleState,HealthStatus]" --output table
```

```
2026-12-07T19:56:00+07:00	2.0
2026-12-07T19:57:00+07:00	1050.5
2026-12-07T19:58:00+07:00	1343.0
2026-12-07T19:59:00+07:00	1320.0
2026-12-07T20:00:00+07:00	1309.0
2026-12-07T20:01:00+07:00	1311.0
2026-12-07T20:02:00+07:00	1320.0
At 2026-12-07T13:02:56Z a monitor alarm TargetTracking-todo-asg-AlarmHigh-8768c066-2d79-4932-b1ab-f3495cc3d40a in state ALARM triggered policy req-100 changing the desired capacity from 2 to 4.  At 2026-12-07T13:03:05Z an instance was started in response to a difference between desired and actual capacity, increasing the capacity from 2 to 4.
--------------------------------------------------------------------
|                     DescribeAutoScalingGroups                    |
+----------------------+-------------------+------------+----------+
|  i-0abc1234def5100a1 |  ap-southeast-1a  |  InService |  Healthy |
|  i-0abc1234def5100a2 |  ap-southeast-1a  |  InService |  Healthy |
|  i-0abc1234def5100b1 |  ap-southeast-1b  |  InService |  Healthy |
|  i-0abc1234def5100b2 |  ap-southeast-1b  |  InService |  Healthy |
+----------------------+-------------------+------------+----------+
```

<mark>get-metric-statistics</mark> trả giờ theo múi giờ máy bạn (+07:00). Mỗi máy nhận khoảng **1.320 request mỗi phút**, gấp 13 lần mục tiêu 100. Theo toán của target tracking cần khoảng 26 máy, nhưng **max là 4** nên desired dừng ở 4. Max chính là cái phanh chi phí: một vòng lặp lỗi hay một đợt bot không thể làm nhóm phình tới 100 máy. Hai máy mới chia đều cho hai AZ. Tab **Activity** trên console ghi cùng nội dung, hai máy mới ở trạng thái chờ warmup:

![Activity history: alarm AlarmHigh ở trạng thái ALARM kích hoạt policy req-100, đổi desired từ 2 lên 4; hai máy mới đang chờ instance warmup]({{ site.baseurl }}/assets/images/post_240/console-19-asg-scaleout.jpg)

**Trả về như cũ**: xoá policy thử tải và đưa desired về 2, không cần chờ 15 phút cho alarm thấp:

```bash
aws autoscaling delete-policy --auto-scaling-group-name todo-asg --policy-name req-100
aws autoscaling set-desired-capacity --auto-scaling-group-name todo-asg --desired-capacity 2
```

ASG chọn hai máy để bỏ (mỗi AZ một máy để giữ cân bằng), deregister khỏi target group, chờ 30 giây drain rồi terminate.

#### Dọn tài nguyên

**Làm tiếp bài 12 ngay**: giữ ASG với 2 máy, ALB và target group. Đừng để qua đêm.

**Dừng ở đây**: chạy khối **dọn toàn bộ đợt bài 10–13** ở cuối [bài 13]({{ site.baseurl }}/aws-services/); nó xoá ASG trước, rồi tới ALB và VPC. Trên console: **Auto Scaling Groups** → chọn <mark>todo-asg</mark> → **Actions** → **Delete** (gõ <mark>delete</mark>): ASG terminate luôn các máy của nó. Rồi **Launch Templates** → <mark>todo-lt</mark> → **Actions** → **Delete template**, sau đó xoá ALB, target group, VPC như hướng dẫn ở bài 10.

**Đừng terminate máy của ASG để "dọn"**: ASG sẽ tạo máy mới thay ngay, đúng như thử 1. Phải xoá ASG (hoặc đặt min = desired = 0).

Lần chạy của tác giả, xoá ASG trên console khi deregistration delay còn để 300 giây mất **gần 6 phút**, vì ASG chờ ALB drain từng máy. Với 30 giây, việc xoá nhanh hơn nhiều.

#### Lỗi hay gặp

- **ASG tạo máy, máy bị thay, tạo máy, bị thay mãi**: máy bị ELB health check đánh dấu unhealthy trước khi app kịp chạy. Tăng **health check grace period**, kiểm tra user data (log ở <mark>/var/log/cloud-init-output.log</mark>), kiểm tra luật Security Group từ ALB.
- **Activity báo <mark>Failed</mark> khi tạo máy**: launch template sai (Security Group thuộc VPC khác với subnet, AMI không tồn tại ở Region, instance profile không có quyền <mark>iam:PassRole</mark>), hoặc hết hạn mức số vCPU của tài khoản. Đọc cột **Cause** trong tab **Activity**.
- **Sửa launch template mà máy mới vẫn như cũ**: ASG trỏ tới một version cố định, hoặc trỏ <mark>$Default</mark> mà bạn chưa đặt version mới làm default. Máy **đang chạy** không bao giờ tự đổi; dùng **instance refresh** để thay dần.
- **Target tracking không thêm máy dù CPU cao vài chục giây**: alarm cần 3 phút liên tiếp; metric EC2 mặc định có chu kỳ 5 phút nếu chưa bật detailed monitoring, nên càng chậm.
- **Nhóm không bớt máy**: alarm thấp cần 15 phút; máy có scale-in protection; một policy khác đang cần nhiều máy hơn; hoặc desired đã bằng min.
- **Xoá ASG lâu**: deregistration delay của target group còn 300 giây.

#### Lưu ý khi làm thật

- Đặt **max** hợp lý và có budget alarm (bài 2). Max là giới hạn chi phí khi có sự cố.
- Máy khởi động càng nhanh thì scale càng hiệu quả: đóng gói app vào AMI dựng sẵn (EC2 Image Builder, Packer) hoặc container, thay vì cài từ đầu trong user data.
- Dùng **ELB health check**, không chỉ EC2 health check: app treo mà máy vẫn chạy thì chỉ ALB phát hiện được.
- Ứng dụng phải stateless và **chịu được việc bị terminate**: xử lý tín hiệu tắt máy, không giữ việc dở dang trong bộ nhớ.
- Deploy phiên bản mới bằng version mới của launch template + **instance refresh**, hoặc blue/green (bài 44).
- Cân nhắc **Spot** cho phần tải chịu được gián đoạn (mixed instances policy), và **Savings Plans** cho phần tải nền luôn chạy.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Luôn giữ N máy chạy, tự thay máy hỏng, kể cả khi tải không đổi | ASG với min = max = desired = N |
| App treo nhưng máy vẫn running, muốn bị thay tự động | ASG dùng ELB health check |
| Máy mới bị thay liên tục ngay sau khi khởi động | Health check grace period quá ngắn |
| Giữ CPU trung bình quanh 50% | Target tracking scaling policy |
| Tải tăng đúng 9 giờ sáng mỗi ngày | Scheduled scaling (hoặc predictive) |
| Tải có chu kỳ, muốn có máy trước khi tải tới | Predictive scaling |
| Cập nhật AMI cho mọi máy trong nhóm mà không downtime | Launch template version mới + instance refresh |
| Chạy script trước khi máy bị terminate (đẩy log, rút khỏi cụm) | Lifecycle hook |
| Scale-in lấy máy nào trước (mặc định) | AZ đông máy nhất, rồi máy dùng template cũ nhất |
| Giảm chi phí cho tải chịu gián đoạn trong ASG | Mixed instances policy với Spot |

#### Câu hỏi ôn tập

**1.** Một web app chạy trên 4 máy EC2 sau ALB trong một ASG chỉ dùng EC2 health check. Thỉnh thoảng app trên một máy bị treo, ALB rút máy đó khỏi vòng chia nhưng máy không bao giờ được thay. Cách sửa?

- A. Tăng desired lên 6
- B. Đổi health check type của ASG sang ELB
- C. Thêm CloudWatch alarm cho CPU
- D. Bật cross-zone load balancing

<details markdown="1">
<summary>Đáp án</summary>

**B.** EC2 health check chỉ thấy máy còn chạy. Với ELB health check, máy bị ALB báo unhealthy sẽ bị ASG thay.
</details>

**2.** Sau khi bật ELB health check, các máy mới liên tục bị terminate và tạo lại. User data mất khoảng 4 phút để cài app. Nguyên nhân?

- A. Max capacity quá thấp
- B. Health check grace period ngắn hơn thời gian khởi động app
- C. Launch template thiếu key pair
- D. Deregistration delay quá dài

<details markdown="1">
<summary>Đáp án</summary>

**B.** Grace period phải dài hơn thời gian từ lúc máy chạy tới lúc app trả lời health check, nếu không ASG thấy máy unhealthy và thay nó. Cách tốt hơn nữa là rút ngắn thời gian khởi động bằng AMI dựng sẵn.
</details>

**3.** Một hệ thống bán vé có lưu lượng tăng gấp 10 lần đúng 20 giờ mỗi tối thứ sáu, tăng trong vòng vài giây. Cách nào đảm bảo đủ máy?

- A. Target tracking theo CPU 50%
- B. Simple scaling với cooldown 300 giây
- C. Scheduled scaling tăng desired trước 20 giờ thứ sáu
- D. Tăng max capacity

<details markdown="1">
<summary>Đáp án</summary>

**C.** Policy theo metric cần vài phút để phản ứng (metric theo phút, alarm cần nhiều chu kỳ, máy cần thời gian khởi động). Tải biết trước giờ thì tạo máy trước bằng scheduled scaling; có thể giữ target tracking để xử lý phần dư.
</details>

**4.** Đội dev phát hành AMI mới có bản vá bảo mật. ASG dùng launch template với version <mark>$Default</mark>. Họ tạo version 2 với AMI mới và đặt làm default. Điều gì xảy ra với 6 máy đang chạy?

- A. Cả 6 máy tự khởi động lại với AMI mới
- B. Không có gì; chỉ máy tạo sau đó dùng AMI mới, cần instance refresh để thay máy cũ
- C. ASG terminate cả 6 máy ngay lập tức
- D. Launch template không cho đổi AMI

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đổi template không đụng tới máy đang chạy. Instance refresh thay dần máy cũ, giữ tỷ lệ máy khoẻ tối thiểu nên không gây downtime.
</details>

**5.** ASG có min 2, max 10, desired 2 và policy target tracking CPU 60%. Một lỗi vòng lặp làm CPU mọi máy lên 100%. Điều gì giới hạn chi phí?

- A. Cooldown
- B. Instance warmup
- C. Max capacity 10
- D. Health check grace period

<details markdown="1">
<summary>Đáp án</summary>

**C.** Desired không bao giờ vượt max. Ở lab, tải cần khoảng 26 máy nhưng nhóm dừng ở 4 vì max = 4. Cooldown và warmup chỉ làm chậm, không chặn.
</details>

#### Tóm tắt

- Auto Scaling group giữ đúng số máy desired trong khoảng min..max, chia đều nhiều AZ, tạo máy từ launch template và tự đăng ký vào target group.
- Bật ELB health check và đặt grace period dài hơn thời gian khởi động app. Máy chết được thay sau khoảng hai phút ở lab.
- Target tracking là policy mặc định nên dùng: thêm máy sau 3 phút vượt mục tiêu, bớt máy sau 15 phút dưới mục tiêu. Tải biết trước thì dùng scheduled hoặc predictive.
- Max là phanh chi phí. Muốn dọn thì xoá ASG, đừng terminate máy của nó.
- Auto Scaling miễn phí; tiền nằm ở máy nó tạo.
