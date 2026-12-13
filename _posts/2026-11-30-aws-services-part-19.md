---
layout: post
title:  "242. AWS cho backend developer (Bài 19: Auto Scaling phần 2: target tracking, step, scheduled, predictive scaling, lifecycle hook, warm pool)."
date:   2026-11-30 11:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2, Auto Scaling, Scaling Policy, Lifecycle Hook, Warm Pool, CloudWatch, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 19
---
Ở Bài 18, ASG giữ đúng số máy và tự thay máy hỏng. Nhưng số máy vẫn do ta đặt: `desired = 2`. Lúc ít khách thì 2 máy là thừa, lúc đông khách thì 2 máy là thiếu.

Bài này cho ASG **tự đổi desired theo tải**. Ta tạo tải thật vào API bằng `curl` và xem ASG tăng từ 2 lên 4 máy, rồi giảm về 2 khi hết tải. Sau đó ta thêm **lifecycle hook** để chen việc của mình vào lúc máy lên và lúc máy bị xoá, và thử **warm pool** để xem máy chuẩn bị sẵn có giúp scale out nhanh hơn không.

> **Trong bài này**
> - Bạn sẽ làm được: tạo **target tracking** theo số request mỗi máy và xem nó scale out, scale in thật; tạo **step scaling** với CloudWatch alarm tự viết; đặt **scheduled action** một lần và lặp lại theo giờ Việt Nam; đọc form **predictive scaling**; gắn **lifecycle hook** lúc máy lên và lúc máy bị xoá; thử **warm pool**; hiểu **cooldown** và **instance warmup**; làm lại bằng Terraform.
> - Lab: 70 phút (phần lớn là chờ alarm). Chi phí: khoảng **0,1 USD**. Dùng lại stack `infra/asg` của Bài 18 (ALB + 2 tới 4 máy `t4g.micro`). Scaling policy, scheduled action, lifecycle hook và warm pool không tốn tiền; máy trong warm pool trạng thái Stopped chỉ tốn tiền ổ đĩa.
> - Đề thi SAA-C03: D2 và D3. Đề hay hỏi: chọn target tracking, step hay scheduled; scale theo hàng đợi SQS; chạy việc trước khi máy bị xoá; app khởi động chậm thì làm gì; cooldown.

> **Thuật ngữ trong bài**
> - **Scaling policy**: quy tắc để ASG tự đổi desired capacity. Có ba loại "động" (dynamic): **target tracking**, **step**, **simple**.
> - **Target tracking**: bạn chọn một số đo và một giá trị đích (ví dụ 100 request mỗi máy mỗi phút). ASG tự scale để số đo quanh giá trị đó.
> - **CloudWatch alarm**: theo dõi một số đo, chuyển sang trạng thái `ALARM` khi số đo vượt ngưỡng đủ lâu. Alarm có thể gọi scaling policy.
> - **Scheduled action**: đổi min/desired/max vào một giờ định trước.
> - **Predictive scaling**: AWS dự báo tải theo lịch sử và tạo máy trước giờ cao điểm.
> - **Lifecycle hook**: giữ máy ở trạng thái chờ (`Pending:Wait`, `Terminating:Wait`) để bạn làm việc của mình trước khi máy vào phục vụ hoặc trước khi máy bị xoá.
> - **Warm pool**: nhóm máy đã khởi động và cài đặt xong, đang stop, sẵn sàng vào ASG khi cần.
> - **Instance warmup**: bao lâu sau khi máy mới lên thì số đo của nó mới được tính.

#### 1. ASG đổi số máy bằng cách nào

##### 1.1. Bốn cách

| Cách | ASG đổi desired khi | Hợp với | Lab |
|---|---|---|---|
| **Bằng tay** | Bạn chạy `set-desired-capacity` hay sửa trên console | Thử nghiệm, sự cố | Bài 18 |
| **Dynamic scaling** (target tracking, step, simple) | Một CloudWatch alarm báo động | Tải lên xuống không đoán trước được | Mục 3, 4 |
| **Scheduled** | Tới giờ đã hẹn | Tải theo lịch biết trước: giờ làm việc, đợt sale | Mục 5 |
| **Predictive** | AWS dự báo giờ tới sẽ đông | Tải lặp lại theo ngày/tuần, máy khởi động chậm | Mục 6 (chỉ console) |

Các cách này dùng chung được. Ví dụ: scheduled đặt min = 3 trong giờ làm việc, target tracking lo phần tăng đột biến trong ngày. Dù cách nào, desired vẫn luôn nằm trong `[min, max]`.

##### 1.2. Target tracking làm việc thế nào

Hãy nghĩ tới máy lạnh: bạn đặt 26 độ, máy lạnh tự chạy mạnh hay yếu để giữ 26 độ. Target tracking cũng vậy:

1. Bạn chọn số đo, ví dụ **số request mỗi máy mỗi phút**, và giá trị đích 100.
2. AWS **tự tạo hai CloudWatch alarm**: `AlarmHigh` (số đo **trên** đích) và `AlarmLow` (số đo **dưới** một ngưỡng thấp hơn đích).
3. `AlarmHigh` báo động thì ASG tính xem cần bao nhiêu máy để số đo về lại 100, rồi tăng desired. `AlarmLow` báo động thì giảm desired.

Hai alarm này không đối xứng: trong lab, `AlarmHigh` cần **3 phút** liên tiếp trên đích, `AlarmLow` cần **15 phút** liên tiếp dưới ngưỡng. Nghĩa là **scale out nhanh, scale in chậm**. Thêm máy thừa một lúc chỉ tốn vài xu; bớt máy quá sớm thì khách bị chậm.

##### 1.3. Chọn số đo nào

| Số đo có sẵn | Nghĩa là gì | Hợp khi |
|---|---|---|
| **Average CPU utilization** | CPU trung bình của các máy trong ASG | App tính toán nhiều, CPU tăng theo tải |
| **Average network in / out** | Byte vào/ra trung bình mỗi máy | App truyền file, stream |
| **ALB request count per target** | Số request ALB gửi tới **mỗi máy** mỗi phút | API sau ALB, mỗi request tốn công gần như nhau |
| **Custom metric** | Số đo của bạn đẩy lên CloudWatch | Worker đọc hàng đợi: số message chờ chia cho số máy |

Lab chọn **request count per target**. Todo API rất nhẹ: vài request mỗi giây gần như không làm CPU tăng, nên scale theo CPU sẽ không thấy gì. Số request thì đo đúng thứ ta muốn: mỗi máy phục vụ tối đa khoảng 100 request mỗi phút.

#### 2. Chuẩn bị

Dùng stack `infra/asg` của Bài 18 (đang chạy app v2, 2 máy). Tạo một thư mục làm việc cho bài (ngang hàng với `infra`), lấy vài giá trị từ output của Terraform:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
ASG=$(terraform -chdir=infra/asg output -raw asg_name)
TGARN=$(terraform -chdir=infra/asg output -raw target_group_arn)
U=$(terraform -chdir=infra/asg output -raw api_url)
ALBARN=$(aws elbv2 describe-target-groups --target-group-arns $TGARN --query "TargetGroups[0].LoadBalancerArns[0]" --output text)
# Target tracking cần "resource label" dạng app/<alb>/<id>/targetgroup/<tg>/<id>
LABEL="${ALBARN#*:loadbalancer/}/${TGARN##*:}"
printf 'ASG=%s\nALBARN=%s\nTGARN=%s\nLABEL=%s\nU=%s\n' $ASG $ALBARN $TGARN $LABEL $U | tee ids.env
```

```
ASG=todo-api-tf-asg
ALBARN=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-asg-tf-alb/dcbf40504ff88327
TGARN=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tf-tg/da0e728cf551e071
LABEL=app/todo-asg-tf-alb/dcbf40504ff88327/targetgroup/todo-asg-tf-tg/da0e728cf551e071
U=http://todo-asg-tf-alb-1882429277.ap-southeast-1.elb.amazonaws.com
```

Ta cần hai script: một script tạo tải, và một script ghi lại trạng thái ASG mỗi 30 giây.

<details markdown="1">
<summary><code>load.sh</code> và <code>watch.sh</code></summary>

```bash
#!/bin/bash
# Gọi /api/info liên tục trong $2 giây, nghỉ 0,15 giây giữa hai lần (đo được khoảng 3,6 request/giây)
U=$1; end=$((SECONDS+$2))
while [ $SECONDS -lt $end ]; do curl -s -o /dev/null -m 3 -w '%{http_code}\n' $U/api/info; sleep 0.15; done
```

`load2.sh` và `load3.sh` giống hệt, chỉ đổi `sleep 0.15` thành `sleep 0.45` (khoảng 1,7 request/giây) và `sleep 2` (khoảng 0,45 request/giây).

```bash
#!/bin/bash
# Mỗi 30 giây: desired, số máy theo trạng thái, trạng thái 2 alarm
source ids.env
end=$((SECONDS+$1))
while [ $SECONDS -lt $end ]; do
  d=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names $ASG --query "AutoScalingGroups[0].[DesiredCapacity, length(Instances)]" --output text | tr '\t' '/')
  st=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names $ASG --query "AutoScalingGroups[0].Instances[].LifecycleState" --output text | tr '\t' '\n' | sort | uniq -c | tr -s ' ' | tr '\n' ',')
  al=$(aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-$ASG --query "MetricAlarms[].[StateValue]" --output text | tr '\n' ' ')
  echo "$(date -u +%T) desired/instances=$d states=[$st] alarms(High Low)=$al"
  sleep 30
done
```
</details>

Giờ trong mọi log của bài là giờ UTC (giờ Việt Nam trừ 7).

#### 3. Target tracking

##### 3.1. Trên console

**EC2 → Auto Scaling groups → todo-api-tf-asg → tab Automatic scaling → Create dynamic scaling policy**:

![Create dynamic scaling policy: Policy type Target tracking scaling; Scaling policy name "Target Tracking Policy"; Metric type Average CPU utilization; Target value 50; Instance warmup 300 seconds; ô "Disable scale in to create only a scale-out policy"]({{ site.baseurl }}/assets/images/post_242/console-02-tt-form.jpg)

Mở ô **Metric type** để thấy các số đo có sẵn:

![Danh sách Metric type: Average CPU utilization, Average CPU utilization (10-second), Average network in (bytes), Average network out (bytes), Application Load Balancer request count per target, Custom CloudWatch metric]({{ site.baseurl }}/assets/images/post_242/console-03-tt-metrics.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Policy type** | Target tracking, step hay simple | Target tracking | Step khi muốn tự quyết thêm bao nhiêu máy ở mỗi mức (mục 4) |
| **Scaling policy name** | Tên, duy nhất trong ASG | `req-per-target-100` | |
| **Metric type** | Số đo cần giữ | ALB request count per target (chọn thêm target group) | CPU nếu app nặng CPU; custom cho worker đọc hàng đợi |
| **Target value** | Giá trị đích | 100 (request mỗi máy mỗi phút) | Đo xem một máy chịu được bao nhiêu rồi đặt thấp hơn một chút |
| **Instance warmup** | Bao lâu sau khi máy mới lên thì số đo của nó mới được tính | Để trống (mặc định 300 giây) | Đặt bằng thời gian app thật sự sẵn sàng; mục 9 |
| **Disable scale in** | Chỉ cho tăng, không cho giảm | Không chọn | Khi bạn muốn tự giảm bằng cách khác (scheduled, tay) |

Lựa chọn **Average CPU utilization (10-second)** là loại mới: CPU đo mỗi 10 giây thay vì mỗi phút, phản ứng nhanh hơn. Lab không dùng nên ta không bàn thêm.

Ta bấm **Cancel** và tạo bằng CLI để thấy rõ hai alarm.

##### 3.2. Bằng CLI

`tt.json`:

```json
{
  "TargetValue": 100,
  "PredefinedMetricSpecification": {
    "PredefinedMetricType": "ALBRequestCountPerTarget",
    "ResourceLabel": "app/todo-asg-tf-alb/dcbf40504ff88327/targetgroup/todo-asg-tf-tg/da0e728cf551e071"
  }
}
```

```bash
source ids.env
aws autoscaling put-scaling-policy --auto-scaling-group-name $ASG --policy-name req-per-target-100 \
  --policy-type TargetTrackingScaling --target-tracking-configuration file://tt.json \
  --query Alarms[].AlarmName --output text
aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-$ASG \
  --query "MetricAlarms[].[AlarmName,ComparisonOperator,Threshold,Period,EvaluationPeriods,DatapointsToAlarm,StateValue]" --output text
```

```
TargetTracking-todo-api-tf-asg-AlarmHigh-89e78e4a-3af3-45d7-b112-6a8ee917a286	TargetTracking-todo-api-tf-asg-AlarmLow-bc8d3ec3-9603-4350-8f84-5697de4eb998
TargetTracking-todo-api-tf-asg-AlarmHigh-89e78e4a-3af3-45d7-b112-6a8ee917a286	GreaterThanThreshold	100.0	60	3	None	INSUFFICIENT_DATA
TargetTracking-todo-api-tf-asg-AlarmLow-bc8d3ec3-9603-4350-8f84-5697de4eb998	LessThanThreshold	90.0	60	15	None	INSUFFICIENT_DATA
```

- Một lệnh tạo ra **hai alarm**. Mô tả của chúng ghi rõ `DO NOT EDIT OR DELETE`: đừng sửa hay xoá tay, xoá policy thì alarm tự mất.
- `AlarmHigh`: trên 100, **3** phút liền. `AlarmLow`: dưới 90, **15** phút liền.
- `INSUFFICIENT_DATA` là chưa đủ số liệu: chưa có request nào.

Trên tab **Automatic scaling** policy hiện thành thẻ:

![Thẻ req-per-target-100: Policy type Target tracking scaling; Enabled; Execute policy when: As required to maintain Application Load Balancer request count per target at 100; Take the action: Add or remove capacity units as required; Instances need 300 seconds to warm up before including in metric; Scale in Enabled]({{ site.baseurl }}/assets/images/post_242/console-01-tt-policy-card.jpg)

##### 3.3. Bắn tải: scale out

Chạy song song hai script: theo dõi trong 25 phút, tạo tải trong 12 phút. Hai phút sau thêm `load2.sh` cho tải rõ ràng vượt ngưỡng.

```bash
./watch.sh 1500 > watch.log &
./load.sh $U 720 > load-codes.txt &      # 08:14:11
./load2.sh $U 600 > load2-codes.txt &    # 08:16:00
```

Tổng cộng khoảng 3,6 + 1,7 = 5,3 request/giây, tức khoảng 318 request mỗi phút. Chia cho 2 máy thì mỗi máy khoảng 159, trên đích 100.

Số đo theo từng phút (cột phải là `Sum` của `RequestCountPerTarget`):

```bash
aws cloudwatch get-metric-statistics --namespace AWS/ApplicationELB --metric-name RequestCountPerTarget \
  --dimensions Name=TargetGroup,Value=targetgroup/todo-asg-tf-tg/da0e728cf551e071 \
  --start-time 2026-12-09T08:12:00Z --end-time 2026-12-09T08:32:00Z --period 60 --statistics Sum \
  --query "sort_by(Datapoints,&Timestamp)[].[Timestamp,Sum]" --output text
```

| Phút (UTC) | Request mỗi máy | Số máy | Ghi chú |
|---|---|---|---|
| 08:14 | 84,5 | 2 | `load.sh` bắt đầu |
| 08:15 | 107 | 2 | Chỉ `load.sh` đã sát 100 |
| 08:16–08:20 | 156,5–159 | 2 | Thêm `load2.sh` |
| 08:21 | 121,5 | 2 → 4 | Máy mới vào giữa phút |
| 08:22–08:25 | 83,7–87,8 | 4 | Đã dưới 100 |
| 08:26 | 18 | 4 | Hết tải chính |
| 08:27 trở đi | 7 | 4 → 2 | Còn `load3.sh` (mục 3.4) |

`watch.log`:

```
08:19:59 desired/instances=2/2 states=[ 2 InService,] alarms(High Low)=OK OK
08:20:30 desired/instances=2/2 states=[ 2 InService,] alarms(High Low)=OK OK
08:21:02 desired/instances=3/3 states=[ 2 InService, 1 Pending,] alarms(High Low)=ALARM OK
08:21:33 desired/instances=3/3 states=[ 3 InService,] alarms(High Low)=ALARM OK
08:22:04 desired/instances=4/4 states=[ 4 InService,] alarms(High Low)=ALARM OK
```

Hỏi ASG vì sao nó thêm máy:

```bash
aws autoscaling describe-scaling-activities --auto-scaling-group-name $ASG --max-items 2 \
  --query "Activities[].[StartTime,Description,Cause]" --output text
```

```
2026-12-09T08:20:59.744000+00:00	Launching a new EC2 instance: i-04f06b92b1f154692	At 2026-12-09T08:20:43Z a monitor alarm TargetTracking-todo-api-tf-asg-AlarmHigh-89e78e4a-3af3-45d7-b112-6a8ee917a286 in state ALARM triggered policy req-per-target-100 changing the desired capacity from 2 to 3.  At 2026-12-09T08:20:58Z an instance was started in response to a difference between desired and actual capacity, increasing the capacity from 2 to 3.
```

![Activity history: hai dòng Launching a new EC2 instance, trạng thái "Waiting for instance warmup"; Cause: alarm TargetTracking-todo-api-tf-asg-AlarmHigh ở trạng thái ALARM gọi policy req-per-target-100, đổi desired từ 2 lên 3 lúc 08:20:43, rồi từ 3 lên 4 lúc 08:21:43]({{ site.baseurl }}/assets/images/post_242/console-08-activity-scaleout.jpg)

Đọc lại:

- Tải vượt 100 rõ ràng từ phút 08:16, nhưng `AlarmHigh` chỉ chuyển `ALARM` lúc **08:20:43**. Alarm cần 3 phút liên tiếp, và trong lab số đo của ALB tới CloudWatch trễ thêm 1–3 phút. Tính từ lúc tải tăng tới lúc có máy mới mất **khoảng 5 phút**. Target tracking không cứu được một đợt tăng đột ngột trong 1–2 phút; cần chừa sẵn máy (min đủ lớn) hoặc dùng scheduled/predictive.
- Máy mới **InService trong vòng 35 giây** (tạo lúc 08:20:58, lần hỏi 08:21:33 đã thấy InService), vì app cài nhanh.
- Một phút sau, alarm **vẫn** `ALARM` nên ASG thêm máy thứ 4 lúc 08:21:43. Lý do: 318 request mỗi phút chia 3 máy vẫn là 106, trên 100. Cần 318 / 100 ≈ 3,2, tức **4 máy**. Với 4 máy, mỗi máy khoảng 84–88: dưới đích, alarm về `OK` lúc 08:25:43.
- Cột trạng thái "Waiting for instance warmup": máy đã chạy nhưng ASG chưa tính số đo của nó cho tới hết warmup (mặc định 300 giây, mục 9).

##### 3.4. Hết tải: scale in

Hết tải chính lúc 08:26. Mình để `load3.sh` chạy (0,45 request/giây) cho ALB còn số đo: không có request nào thì ALB không gửi số liệu, alarm rơi vào `INSUFFICIENT_DATA` và không ai biết tải đã thấp.

Trong lúc chờ, tôi xem lại `AlarmLow` và thấy một điều thú vị: **ngưỡng của nó đã đổi**. Lệnh dưới chạy lúc 08:45, sau lần bớt máy đầu tiên:

```bash
aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-$ASG \
  --query "MetricAlarms[].[ComparisonOperator,Threshold,EvaluationPeriods,StateValue,AlarmConfigurationUpdatedTimestamp]" --output text
```

```
GreaterThanThreshold	100.0	3	OK	2026-12-09T15:13:56.580000+07:00
LessThanThreshold	70.0	15	ALARM	2026-12-09T15:43:19.516000+07:00
```

| Lúc | Số máy | Ngưỡng `AlarmLow` |
|---|---|---|
| Vừa tạo policy | 2 | 90 |
| 08:21:43, sau khi lên 4 máy | 4 | 75 |
| 08:43:19, sau khi xuống 3 máy | 3 | 70 |

AWS tự chỉnh ngưỡng thấp mỗi khi số máy đổi. Cách tính không được công bố rõ; với 4 máy, 75 đúng bằng 100 × 3/4, tức là bớt một máy thì 3 máy còn lại vẫn không vượt đích, khỏi phải thêm máy lại ngay. Bạn không cần tự tính, chỉ cần nhớ: **đừng sửa tay hai alarm này**.

Từ phút 08:26 số đo dưới 75 (18, rồi 7) nên khoảng 15 phút sau, lúc **08:43:19**, `AlarmLow` báo động:

```bash
aws autoscaling describe-scaling-activities --auto-scaling-group-name $ASG --max-items 2 \
  --query "Activities[].[StartTime,EndTime,StatusCode,Description,Cause]" --output text
```

<details markdown="1">
<summary>Kết quả (hai lần bớt máy)</summary>

```
2026-12-09T08:45:26.412000+00:00	2026-12-09T08:47:04+00:00	Successful	Terminating EC2 instance: i-0098102141d6a4372	At 2026-12-09T08:45:18Z a monitor alarm TargetTracking-todo-api-tf-asg-AlarmLow-bc8d3ec3-9603-4350-8f84-5697de4eb998 in state ALARM triggered policy req-per-target-100 changing the desired capacity from 3 to 2.  At 2026-12-09T08:45:26Z an instance was taken out of service in response to a difference between desired and actual capacity, shrinking the capacity from 3 to 2.  At 2026-12-09T08:45:26Z instance i-0098102141d6a4372 was selected for termination.
2026-12-09T08:43:31.183000+00:00	2026-12-09T08:44:49+00:00	Successful	Terminating EC2 instance: i-0b02cb3a14fb34f4d	At 2026-12-09T08:43:19Z a monitor alarm TargetTracking-todo-api-tf-asg-AlarmLow-bc8d3ec3-9603-4350-8f84-5697de4eb998 in state ALARM triggered policy req-per-target-100 changing the desired capacity from 4 to 3.  At 2026-12-09T08:43:30Z an instance was taken out of service in response to a difference between desired and actual capacity, shrinking the capacity from 4 to 3.  At 2026-12-09T08:43:31Z instance i-0b02cb3a14fb34f4d was selected for termination.
```
</details>

```
08:43:12 desired/instances=4/4 states=[ 4 InService,] alarms(High Low)=OK OK
08:43:43 desired/instances=3/4 states=[ 3 InService, 1 Terminating,] alarms(High Low)=OK ALARM
08:44:15 desired/instances=3/4 states=[ 3 InService, 1 Terminating:Wait,] alarms(High Low)=OK ALARM
08:45:17 desired/instances=3/3 states=[ 3 InService,] alarms(High Low)=OK ALARM
08:45:49 desired/instances=2/3 states=[ 2 InService, 1 Terminating,] alarms(High Low)=OK ALARM
08:47:23 desired/instances=2/2 states=[ 2 InService,] alarms(High Low)=OK ALARM
```

- Bớt **từng máy một**: 4 → 3 lúc 08:43, 3 → 2 lúc 08:45 (alarm vẫn `ALARM` nên policy được gọi lại). Không xuống dưới min 2.
- Trạng thái `Terminating:Wait` là do lifecycle hook tôi đã gắn trong lúc chờ (mục 7).
- `load.sh` và `load2.sh` gửi 2.579 + 1.038 = 3.617 request; `load3.sh` (chạy tới 09:04, qua cả mục 4 và 5) gửi 1.128 request. **Tất cả 200**. Scale out và scale in không làm khách thấy lỗi: máy mới chỉ nhận request khi healthy, máy cũ được huỷ đăng ký (30 giây deregistration delay) trước khi tắt.

#### 4. Step scaling (và simple scaling)

Target tracking tự tính cần bao nhiêu máy. **Step scaling** để bạn tự quyết: vượt ngưỡng ít thì thêm 1 máy, vượt nhiều thì thêm 2. Đổi lại, bạn phải **tự tạo CloudWatch alarm**.

##### 4.1. Trên console

Cùng form, chọn **Policy type → Step scaling**:

![Create dynamic scaling policy với Policy type Step scaling: Scaling policy name; CloudWatch alarm (chọn alarm có sẵn, nút làm mới, liên kết Create a CloudWatch alarm); dòng "breaches the alarm threshold: Metric name >= Threshold..."; Take the action: Add, 0 capacity units; nút Add step]({{ site.baseurl }}/assets/images/post_242/console-04-step-form.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **CloudWatch alarm** | Alarm gọi policy này. Phải tạo trước | `todo-asg-req-high`: request mỗi máy > 100, 2 phút liền | |
| **Take the action** | `Add`, `Remove` hay `Set to` | Add | Policy scale in thì `Remove`, gắn với một alarm "thấp" |
| **Số + đơn vị** | Thêm bao nhiêu: `capacity units` (máy) hoặc `percent of group` | 1 máy khi vượt 0–50; 2 máy khi vượt từ 50 trở lên | Nhóm lớn thì dùng phần trăm |
| **Add step** | Thêm một mức | 2 mức | Tải có thể tăng rất mạnh thì thêm mức cao |
| **Instance warmup** (dưới form) | Máy mới chưa được tính trong bao lâu | 60 giây | |

##### 4.2. Bằng CLI

Xoá target tracking trước để hai policy không cùng điều khiển một ASG. Xoá policy thì hai alarm của nó cũng mất:

```bash
aws autoscaling delete-policy --auto-scaling-group-name $ASG --policy-name req-per-target-100 && echo OK
aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-$ASG --query "length(MetricAlarms)"
```

```
OK
0
```

Tạo policy, rồi tạo alarm trỏ tới policy:

```bash
POLICY=$(aws autoscaling put-scaling-policy --auto-scaling-group-name $ASG --policy-name step-out \
  --policy-type StepScaling --adjustment-type ChangeInCapacity --metric-aggregation-type Average \
  --estimated-instance-warmup 60 \
  --step-adjustments MetricIntervalLowerBound=0,MetricIntervalUpperBound=50,ScalingAdjustment=1 \
                     MetricIntervalLowerBound=50,ScalingAdjustment=2 \
  --query PolicyARN --output text)
echo $POLICY

aws cloudwatch put-metric-alarm --alarm-name todo-asg-req-high \
  --namespace AWS/ApplicationELB --metric-name RequestCountPerTarget \
  --dimensions Name=TargetGroup,Value=targetgroup/todo-asg-tf-tg/da0e728cf551e071 \
  --statistic Sum --period 60 --evaluation-periods 2 --threshold 100 \
  --comparison-operator GreaterThanThreshold \
  --alarm-actions $POLICY --tags Key=Project,Value=aws-lab && echo OK
```

```
arn:aws:autoscaling:ap-southeast-1:111122223333:scalingPolicy:05b57d9d-fc86-4f35-a6b2-b8bf935bfe71:autoScalingGroupName/todo-api-tf-asg:policyName/step-out
OK
```

`MetricIntervalLowerBound` / `UpperBound` tính **so với ngưỡng của alarm**, không phải giá trị tuyệt đối. Ngưỡng là 100, nên:

| Bước | Khoảng so với ngưỡng | Request mỗi máy | Thêm |
|---|---|---|---|
| 1 | 0 tới 50 | 100 tới 150 | 1 máy |
| 2 | 50 trở lên | 150 trở lên | 2 máy |

Console dịch lại đúng như vậy:

![Thẻ step-out: Policy type Step scaling; Execute policy when todo-asg-req-high breaches the alarm threshold: RequestCountPerTarget > 100 for 2 out of 2 periods of 60 seconds for the metric dimensions TargetGroup = targetgroup/todo-asg-tf-tg/da0e728cf551e071; Take the action: Add 1 capacity units when 100 <= RequestCountPerTarget < 150, Add 2 capacity units when 150 <= RequestCountPerTarget < +infinity; Instances need 60 seconds to warm up after each step]({{ site.baseurl }}/assets/images/post_242/console-11-step-policy-card.jpg)

##### 4.3. Bắn tải

Lúc này ASG có 2 máy. Chạy lại `load.sh` và `load2.sh` 7 phút từ 08:47:43:

```bash
./load.sh $U 420 > step-codes1.txt &
./load2.sh $U 420 > step-codes2.txt &
```

```bash
aws cloudwatch describe-alarm-history --alarm-name todo-asg-req-high --history-item-type StateUpdate \
  --query "AlarmHistoryItems[].[Timestamp,HistorySummary]" --output text
aws cloudwatch describe-alarms --alarm-names todo-asg-req-high --query "MetricAlarms[0].StateReason" --output text
aws autoscaling describe-scaling-activities --auto-scaling-group-name $ASG --max-items 1 \
  --query "Activities[].[StartTime,Cause]" --output text
```

```
2026-12-09T15:52:29.359000+07:00	Alarm updated from OK to ALARM
2026-12-09T15:48:29.360000+07:00	Alarm updated from INSUFFICIENT_DATA to OK
Threshold Crossed: 2 datapoints [173.5 (09/12/26 08:49:00), 168.0 (09/12/26 08:48:00)] were greater than the threshold (100.0).
2026-12-09T08:52:36.676000+00:00	At 2026-12-09T08:52:29Z a monitor alarm todo-asg-req-high in state ALARM triggered policy step-out changing the desired capacity from 2 to 4.  At 2026-12-09T08:52:35Z an instance was started in response to a difference between desired and actual capacity, increasing the capacity from 2 to 4.
```

- Số đo 173,5 vượt ngưỡng 73,5, rơi vào bước 2 nên ASG **thêm 2 máy một lần**: 2 → 4. Target tracking ở mục 3 đi 2 → 3 → 4 mất một phút; step scaling làm một bước.
- Lại thấy độ trễ: hai phút 08:48 và 08:49 đã vượt, nhưng alarm báo động lúc 08:52:29, khoảng 2,5 phút sau khi phút 08:49 kết thúc.
- 1.482 + 723 = 2.205 request trong mục này, tất cả 200.

##### 4.4. Simple scaling

**Simple scaling** là loại cũ nhất: một alarm, một hành động (ví dụ thêm 1 máy). Sau mỗi lần chạy, nó **chờ hết cooldown** (mặc định 300 giây) mới phản ứng tiếp, kể cả khi tải vẫn tăng. Step scaling thì không bị khoá như vậy: nó vẫn phản ứng với alarm trong lúc máy mới đang khởi động, chỉ không tính máy đang warmup hai lần.

| | Target tracking | Step | Simple |
|---|---|---|---|
| Ai tạo alarm | AWS | Bạn | Bạn |
| Thêm bao nhiêu máy | AWS tự tính | Theo mức bạn đặt | Một con số cố định |
| Scale in | Có sẵn (alarm thấp) | Policy riêng + alarm riêng | Policy riêng + alarm riêng |
| Chờ giữa hai lần | Instance warmup | Instance warmup | **Cooldown**, khoá cả policy |
| Nên dùng | **Mặc định nên chọn** | Cần kiểm soát từng mức | Hầu như không còn lý do dùng |

#### 5. Scheduled scaling

##### 5.1. Trên console

Tab **Automatic scaling**, kéo xuống **Scheduled actions → Create scheduled action**:

![Create scheduled action: Name; thông báo "Provide at least one value for Desired, Min, or Max Capacity"; ba ô Desired capacity, Min, Max; Recurrence: Once; Time zone: Etc/UTC, dòng "Current time in selected time zone is 2026-12-09/08:17 UTC"; Start date, Start time]({{ site.baseurl }}/assets/images/post_242/console-07-scheduled-form.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Desired / Min / Max** | Giá trị mới tại thời điểm hẹn. Điền ít nhất một ô; ô trống giữ nguyên | Lần một: desired 2. Lặp lại: min 3 | Đặt **min** thay vì desired khi đi cùng target tracking (mục 5.3) |
| **Recurrence** | `Once` hoặc lặp lại (mỗi giờ, ngày, tuần, hay biểu thức cron) | Once; và `0 8 * * MON-FRI` | |
| **Time zone** | Múi giờ để hiểu giờ hẹn và cron | `Asia/Ho_Chi_Minh` cho lịch lặp lại | Luôn đặt múi giờ thật, tránh tự cộng trừ 7 |
| **Start / End** | Lúc chạy (Once) hoặc khoảng thời gian lịch có hiệu lực | | Đợt sale có ngày bắt đầu và kết thúc |

##### 5.2. Bằng CLI

ASG đang có 4 máy sau mục 4 (step-out không có policy giảm). Hẹn 08:58 đưa về 2, và một lịch lặp lại: 8 giờ sáng các ngày trong tuần, giờ Việt Nam, min lên 3.

```bash
aws autoscaling put-scheduled-update-group-action --auto-scaling-group-name $ASG \
  --scheduled-action-name back-to-2 --start-time 2026-12-09T08:58:00Z --desired-capacity 2 && echo OK
aws autoscaling put-scheduled-update-group-action --auto-scaling-group-name $ASG \
  --scheduled-action-name workday-morning --recurrence "0 8 * * MON-FRI" --time-zone Asia/Ho_Chi_Minh --min-size 3 && echo OK
aws autoscaling describe-scheduled-actions --auto-scaling-group-name $ASG \
  --query "ScheduledUpdateGroupActions[].[ScheduledActionName,StartTime,Recurrence,TimeZone,MinSize,DesiredCapacity,MaxSize]" --output table
```

```
OK
OK
-----------------------------------------------------------------------------------------------------------------
|                                           DescribeScheduledActions                                            |
+-----------------+-----------------------------+------------------+-------------------+-------+-------+--------+
|  back-to-2      |  2026-12-09T08:58:00+00:00  |  None            |  None             |  None |  2    |  None  |
|  workday-morning|  2026-12-10T01:00:00+00:00  |  0 8 * * MON-FRI |  Asia/Ho_Chi_Minh |  3    |  None |  None  |
+-----------------+-----------------------------+------------------+-------------------+-------+-------+--------+
```

`workday-morning` lần chạy tới là `2026-12-10T01:00:00Z`, đúng 8 giờ sáng giờ Việt Nam.

![Scheduled actions (2): back-to-2, Desired 2; workday-m..., Recurrence 0 8 * * MON..., Time zone Asia/Ho_Ch..., Min 3]({{ site.baseurl }}/assets/images/post_242/console-12-scheduled-list.jpg)

Tới giờ:

```
2026-12-09T08:58:18.884000+00:00	2026-12-09T08:59:55+00:00	Terminating EC2 instance: i-04c51146a81536bb5	At 2026-12-09T08:58:08Z a scheduled action update of AutoScalingGroup constraints to min: 2, max: 4, desired: 2 changing the desired capacity from 4 to 2.  At 2026-12-09T08:58:08Z the scheduled action back-to-2 executed. Setting desired capacity from 4 to 2. ...
```

```bash
aws autoscaling describe-scheduled-actions --auto-scaling-group-name $ASG \
  --query "ScheduledUpdateGroupActions[].ScheduledActionName" --output text
```

```
workday-morning
```

- Chạy lúc 08:58:08, trễ 8 giây so với giờ hẹn. Hai máy bị xoá cùng lúc.
- Action loại `Once` chạy xong là **tự biến mất**. Action lặp lại thì còn.

##### 5.3. Scheduled và target tracking dùng chung

Nếu scheduled đặt **desired** = 5 lúc 8 giờ mà tải thấp, target tracking sẽ kéo xuống lại sau 15 phút. Muốn "từ 8 giờ luôn có ít nhất 3 máy" thì đặt **min** = 3 (như `workday-morning`), và một action khác lúc 20 giờ trả min về 2. Target tracking vẫn được tăng trên 3 khi đông.

#### 6. Predictive scaling (chỉ console)

Predictive scaling đọc lịch sử số đo (ít nhất 24 giờ, tốt nhất vài tuần) để dự báo tải từng giờ trong hai ngày tới, rồi **tạo máy trước** giờ cao điểm. Stack lab mới chạy vài giờ nên không có gì để dự báo; ta chỉ đọc form.

Tab **Automatic scaling → Create predictive scaling policy**:

![Create predictive scaling policy: giải thích "Predictive scaling builds a forecast based on historical data and scales out capacity in advance of forecasted hourly load"; Policy details: Scaling policy name; Turn on scaling: công tắc "Scale based on forecast" (tắt thì chỉ dự báo, không tạo máy); Metrics and target utilization]({{ site.baseurl }}/assets/images/post_242/console-05-predictive-top.jpg)

![Phần dưới form: metric CPU utilization; Target utilization 50% per instance; Additional scaling settings: Pre-launch instances 5 minutes (0 tới 60); Max capacity behavior: ô "Buffer maximum capacity above the forecasted capacity"]({{ site.baseurl }}/assets/images/post_242/console-06-predictive-settings.jpg)

| Ô | Nghĩa là gì | Khi nào nên đổi |
|---|---|---|
| **Scale based on forecast** | Tắt: chỉ **dự báo** (forecast only), không đổi số máy. Bật: tạo máy theo dự báo | Để tắt 1–2 tuần, xem dự báo có đúng không rồi mới bật |
| **Metrics** | Cặp số đo: tải (ví dụ tổng CPU, tổng request) và số đo dùng để tính số máy | Chọn giống target tracking để hai bên "nói cùng ngôn ngữ" |
| **Target utilization** | Mỗi máy nên ở mức bao nhiêu | |
| **Pre-launch instances** | Tạo máy sớm bao nhiêu phút trước giờ dự báo | Bằng thời gian máy khởi động xong |
| **Max capacity behavior** | Dự báo vượt max thì có được vượt max không, vượt bao nhiêu phần trăm | Mặc định không vượt |

Predictive lo việc **có máy trước** giờ đông; bớt máy lúc vắng và đỡ phần tăng bất ngờ vẫn là việc của target tracking. Vì vậy thường dùng hai cái **cùng nhau**.

#### 7. Lifecycle hook

##### 7.1. Để làm gì

Bình thường máy mới vừa chạy xong là vào target group, và máy bị xoá thì tắt ngay sau khi huỷ đăng ký. Lifecycle hook **chặn lại ở giữa**:

![Sơ đồ ba hàng. Scale out: Pending → Pending:Wait (chưa vào target group; cài đặt, kéo config, warm cache) → Pending:Proceed → InService (ASG đăng ký máy vào target group). Scale in: InService → Terminating (huỷ đăng ký khỏi target group, deregistration delay 30 s) → Terminating:Wait (gọi complete: 20 s; không ai gọi: 120 s rồi CONTINUE) → Terminating:Proceed → Terminated. Warm pool Stopped: Warmed:Pending → Warmed:Pending:Wait (hook chạy cả lúc máy vào warm pool) → Warmed:Stopped → scale out → Pending → Pending:Wait → InService (máy bật lại, không chạy lại user data)]({{ site.baseurl }}/assets/images/post_242/lifecycle-states.svg)

| Hook | Ví dụ việc cần làm |
|---|---|
| **Launching** (`Pending:Wait`) | Chờ user data cài xong, tải config, nạp cache, chạy smoke test trước khi nhận khách |
| **Terminating** (`Terminating:Wait`) | Đẩy log còn lại lên S3, làm nốt job đang dở, gỡ máy khỏi hệ thống khác (DNS nội bộ, license) |

Máy ở `*:Wait` cho tới khi:

- có ai gọi `complete-lifecycle-action` với `CONTINUE` (đi tiếp) hoặc `ABANDON` (máy mới thì bị xoá; máy đang xoá thì vẫn bị xoá), hoặc
- hết **heartbeat timeout**: ASG dùng **default result**. Việc còn dài thì gọi `record-lifecycle-action-heartbeat` để gia hạn.

Trong thực tế, ai gọi `complete-lifecycle-action`? Thường là chính máy đó (cuối user data, cần IAM role có quyền `autoscaling:CompleteLifecycleAction`) hoặc một Lambda nhận sự kiện từ EventBridge. Máy lab nằm ở subnet private không có NAT nên không gọi được API AWS; ta gọi từ laptop bằng một script.

##### 7.2. Tạo hook

Trên console: tab **Instance management → Lifecycle hooks → Create lifecycle hook**. Bằng CLI:

```bash
aws autoscaling put-lifecycle-hook --auto-scaling-group-name $ASG --lifecycle-hook-name on-launch \
  --lifecycle-transition autoscaling:EC2_INSTANCE_LAUNCHING --heartbeat-timeout 300 --default-result CONTINUE
aws autoscaling put-lifecycle-hook --auto-scaling-group-name $ASG --lifecycle-hook-name on-terminate \
  --lifecycle-transition autoscaling:EC2_INSTANCE_TERMINATING --heartbeat-timeout 300 --default-result CONTINUE
aws autoscaling describe-lifecycle-hooks --auto-scaling-group-name $ASG \
  --query "LifecycleHooks[].[LifecycleHookName,LifecycleTransition,HeartbeatTimeout,GlobalTimeout,DefaultResult]" --output table
```

```
--------------------------------------------------------------------------------------
|                               DescribeLifecycleHooks                               |
+--------------+----------------------------------------+------+--------+------------+
|  on-launch   |  autoscaling:EC2_INSTANCE_LAUNCHING    |  300 |  30000 |  CONTINUE  |
|  on-terminate|  autoscaling:EC2_INSTANCE_TERMINATING  |  300 |  30000 |  CONTINUE  |
+--------------+----------------------------------------+------+--------+------------+
```

![Instance management: Instance lifecycle policy for lifecycle hooks, Termination hook abandon behavior: Terminate (default), nút Manage policy; Lifecycle hooks (2): on-launch, autoscaling:EC2_INSTAN..., CONTINUE, 300; on-terminate, autoscaling:EC2_INSTAN..., CONTINUE, 300; các cột Notification target ARN, Role ARN để trống]({{ site.baseurl }}/assets/images/post_242/console-09-lifecycle-hooks.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Lifecycle transition** | Hook lúc máy lên hay lúc máy bị xoá | Mỗi loại một hook | |
| **Heartbeat timeout** | Chờ tối đa bao lâu nếu không ai trả lời. Mặc định 3600 giây | 300 | Bằng thời gian việc của bạn cần, cộng dư một chút |
| **Global timeout** | Giới hạn tổng kể cả khi gia hạn: 100 lần heartbeat (tối đa 48 giờ) | 30000 (AWS tự tính) | Không đặt được |
| **Default result** | Hết giờ thì làm gì: `CONTINUE` hay `ABANDON` | CONTINUE | Hook lúc lên: `ABANDON` nếu máy chưa sẵn sàng thì thà bỏ |
| **Notification target / Role** | Gửi thông báo tới SNS hoặc SQS | Không | Dùng EventBridge thì không cần |
| **Termination hook abandon behavior** | Hook lúc xoá bị `ABANDON` thì terminate máy (mặc định) hay giữ máy ở trạng thái `Retained` để điều tra | Mặc định | Cần giữ máy lỗi lại xem |

##### 7.3. Xem hook chạy

Script nhỏ thay cho "máy tự báo xong": tìm máy ở `*:Wait`, chờ 20 giây (giả vờ đang làm việc), rồi gọi `complete-lifecycle-action`.

<details markdown="1">
<summary><code>hookwatch.sh</code></summary>

```bash
#!/bin/bash
# Mỗi 5 giây tìm máy đang ở *:Wait; ghi lại, chờ 20 giây (giả lập việc cần làm), rồi complete-lifecycle-action
source ids.env
end=$((SECONDS+$1))
while [ $SECONDS -lt $end ]; do
  aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names $ASG --query "AutoScalingGroups[0].Instances[?ends_with(LifecycleState,'Wait')].[InstanceId,LifecycleState]" --output text | while read id st; do
    [ -z "$id" ] && continue
    grep -q "$id $st" hook-seen.txt 2>/dev/null && continue
    echo "$id $st" >> hook-seen.txt
    echo "$(date -u +%T) $id vào $st"
    ( sleep 20
      case $st in *Pending:Wait) h=on-launch;; *) h=on-terminate;; esac
      echo "$(date -u +%T) \$ aws autoscaling complete-lifecycle-action --auto-scaling-group-name \$ASG --lifecycle-hook-name $h --instance-id $id --lifecycle-action-result CONTINUE"
      aws autoscaling complete-lifecycle-action --auto-scaling-group-name $ASG --lifecycle-hook-name $h --instance-id $id --lifecycle-action-result CONTINUE 2>&1
      echo "$(date -u +%T) exit=$?" ) &
  done
  sleep 5
done
```

Máy trong warm pool (mục 8) không nằm trong `Instances` của ASG; bản `warmwatch.sh` giống hệt nhưng hỏi `aws autoscaling describe-warm-pool --auto-scaling-group-name $ASG --query "Instances[?ends_with(...)]..."`.
</details>

Mình gắn hook từ 08:21:51 (giữa mục 3) và để `hookwatch.sh` chạy suốt các mục sau. Nhật ký của nó:

```
08:44:07 i-0b02cb3a14fb34f4d vào Terminating:Wait
08:44:27 $ aws autoscaling complete-lifecycle-action --auto-scaling-group-name $ASG --lifecycle-hook-name on-terminate --instance-id i-0b02cb3a14fb34f4d --lifecycle-action-result CONTINUE
08:44:28 exit=0
08:46:02 i-0098102141d6a4372 vào Terminating:Wait
08:46:22 $ aws autoscaling complete-lifecycle-action ... --lifecycle-hook-name on-terminate --instance-id i-0098102141d6a4372 ...
08:46:23 exit=0
08:52:42 i-04c51146a81536bb5 vào Pending:Wait
08:52:42 i-07fad2742b6830108 vào Pending:Wait
08:53:02 $ aws autoscaling complete-lifecycle-action ... --lifecycle-hook-name on-launch --instance-id i-04c51146a81536bb5 ...
08:53:02 $ aws autoscaling complete-lifecycle-action ... --lifecycle-hook-name on-launch --instance-id i-07fad2742b6830108 ...
08:53:02 exit=0
08:53:03 exit=0
08:58:53 i-04c51146a81536bb5 vào Terminating:Wait
08:58:53 i-07fad2742b6830108 vào Terminating:Wait
08:59:13 $ aws autoscaling complete-lifecycle-action ... --lifecycle-hook-name on-terminate ...
```

| Lúc nào | Chuyện gì | Thời gian |
|---|---|---|
| Scale in mục 3.4 | `Terminating` (huỷ đăng ký, 30 giây) → `Terminating:Wait` → script gọi complete → `Terminating:Proceed` → tắt | 08:43:31 → 08:44:49, khoảng 80 giây |
| Step scaling mục 4.3 | Hai máy mới dừng ở `Pending:Wait` 20 giây, **chưa** được đăng ký vào target group | 08:52:35 → InService trước 08:53:08 |
| Scheduled mục 5.2 | Hai máy cùng `Terminating:Wait` | 08:58:53 → 08:59:13 |
| Không ai gọi complete (mục 10.2) | Máy nằm `Terminating:Wait` tới hết heartbeat 120 giây, rồi đi tiếp theo default `CONTINUE` | Khoảng 09:07:20 → 09:09:18 |

Hook làm mỗi lần thêm hay bớt máy chậm thêm đúng bằng thời gian bạn giữ máy. Đặt heartbeat vừa đủ: quá dài thì một lần máy lỗi không trả lời là ASG đứng chờ lâu.

#### 8. Warm pool

##### 8.1. Ý tưởng

Máy mới phải: khởi động hệ điều hành, chạy user data (cài gói, tải code), app khởi động, nạp cache. Với app nặng, việc này mất vài phút, và target tracking đã chậm sẵn vài phút (mục 3.3).

**Warm pool** làm trước các bước đó: tạo máy, chạy user data, rồi **stop** máy và để sẵn đó. Khi ASG cần thêm máy, nó **start** máy trong warm pool thay vì tạo máy mới. Máy đang stop chỉ tốn tiền ổ EBS.

##### 8.2. Trên console

Tab **Instance management → Warm pool → Create warm pool**:

![Create warm pool: Warm pool instance state: Stopped (Keep a warm pool of stopped instances to reduce your compute cost); Minimum warm pool size 0 instances; Instance reuse: ô "Reuse on scale in"; Warm pool size: Default specification (bằng max trừ desired) hoặc Custom specification]({{ site.baseurl }}/assets/images/post_242/console-10-warm-pool-form.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Warm pool instance state** | Máy trong pool để `Stopped`, `Running` hay `Hibernated` | Stopped | `Hibernated`: giữ cả RAM, app nạp cache sẵn; `Running`: nhanh nhất nhưng tốn tiền như máy thường |
| **Minimum warm pool size** | Ít nhất bao nhiêu máy trong pool | 1 | |
| **Reuse on scale in** | Khi scale in thì stop máy và trả về pool thay vì xoá | Không | Tải lên xuống nhiều lần trong ngày |
| **Warm pool size** | Mặc định: **max − desired**. Custom: đặt "max prepared capacity" | Mặc định: 4 − 2 = 2 | Max lớn mà chỉ cần ít máy chờ thì đặt custom |

##### 8.3. Bằng CLI

Lúc này ASG 2 máy, vẫn còn hai lifecycle hook.

```bash
aws autoscaling put-warm-pool --auto-scaling-group-name $ASG --pool-state Stopped --min-size 1 && echo OK
```

Theo dõi bằng một vòng lặp hỏi cả ASG và warm pool mỗi 15 giây (4 ký tự cuối là đuôi instance ID):

```
09:00:45 ASG[ 4692:InService d3eb:InService ] WARM[ ]
09:01:01 ASG[ 4692:InService d3eb:InService ] WARM[ 0df1:Warmed:Pending:Wait 703c:Warmed:Pending:Wait ]
09:01:33 ASG[ 4692:InService d3eb:InService ] WARM[ 0df1:Warmed:Pending:Proceed 703c:Warmed:Pending:Proceed ]
09:02:06 ASG[ 4692:InService d3eb:InService ] WARM[ 0df1:Warmed:Stopped 703c:Warmed:Stopped ]
```

```bash
aws autoscaling describe-warm-pool --auto-scaling-group-name $ASG \
  --query "{Config:WarmPoolConfiguration,Instances:Instances[].[InstanceId,AvailabilityZone,LifecycleState]}" --output json
aws ec2 describe-instances --instance-ids i-0b490f42e42460df1 i-0cdaccd6064cb703c \
  --query "Reservations[].Instances[].[InstanceId,State.Name]" --output text
```

<details markdown="1">
<summary>Kết quả</summary>

```
{
    "Config": {
        "MinSize": 1,
        "PoolState": "Stopped"
    },
    "Instances": [
        [
            "i-0b490f42e42460df1",
            "ap-southeast-1a",
            "Warmed:Stopped"
        ],
        [
            "i-0cdaccd6064cb703c",
            "ap-southeast-1b",
            "Warmed:Stopped"
        ]
    ]
}
i-0cdaccd6064cb703c	stopped
i-0b490f42e42460df1	stopped
```
</details>

- Pool có **2 máy** (max 4 − desired 2), mỗi AZ một máy.
- Hook lúc lên chạy **cả khi máy vào pool** (`Warmed:Pending:Wait`). Đây chính là chỗ để chờ user data cài xong rồi mới cho máy stop.
- Khoảng 1,5 phút từ lúc tạo pool tới khi hai máy đã stop.

##### 8.4. Warm pool có nhanh hơn không

Đo thời gian từ `set-desired-capacity 3` tới khi target group có 3 máy `healthy`, hai lần: có warm pool và không có warm pool (xoá pool bằng `delete-warm-pool --force-delete`, đưa về 2 máy rồi làm lại).

```bash
aws autoscaling set-desired-capacity --auto-scaling-group-name $ASG --desired-capacity 3
# rồi mỗi 5 giây: aws elbv2 describe-target-health --target-group-arn $TGARN ...
```

<details markdown="1">
<summary>Hai lần đo</summary>

Có warm pool:

```
09:02:31 $ aws autoscaling set-desired-capacity --auto-scaling-group-name $ASG --desired-capacity 3
09:02:32 TG[ d3eb:healthy 4692:healthy ]
09:03:04 TG[ d3eb:healthy 4692:healthy ]
09:03:10 TG[ d3eb:healthy 4692:healthy 703c:healthy ]

09:02:38 ASG[ 4692:InService 703c:Pending d3eb:InService ] WARM[ 0df1:Warmed:Stopped ]
09:02:54 ASG[ 4692:InService 703c:Pending:Wait d3eb:InService ] WARM[ 0df1:Warmed:Stopped ]
09:03:09 ASG[ 4692:InService 703c:InService d3eb:InService ] WARM[ 0df1:Warmed:Stopped ]
```

Không có warm pool:

```
09:04:51 $ aws autoscaling set-desired-capacity --auto-scaling-group-name $ASG --desired-capacity 3
09:04:52 TG[ d3eb:healthy 703c:healthy ]
09:05:19 TG[ d3eb:healthy 703c:healthy ]
09:05:25 TG[ d3eb:healthy 8aaf:initial 703c:healthy ]
09:05:30 TG[ d3eb:healthy 8aaf:healthy 703c:healthy ]
```
</details>

| | Có warm pool (máy `703c` start lại) | Máy mới hoàn toàn (`8aaf`) |
|---|---|---|
| Vào `Pending:Wait` | 09:02:45 | 09:05:02 |
| Script gọi complete | 09:03:05 | 09:05:22 |
| Healthy trong target group | 09:03:10 | 09:05:30 |
| **Tổng** | **39 giây** | **39 giây** |

**Bằng nhau.** Lý do: app của ta cài xong trong khoảng 30 giây, và 20 giây chờ hook (giả lập) chiếm phần lớn. Warm pool không có gì để tiết kiệm. Kết luận thật: **warm pool chỉ đáng dùng khi máy mới cần vài phút mới sẵn sàng** (cài nhiều gói, tải model, nạp cache lớn). Với máy khởi động nhanh, đơn giản hơn là làm AMI có sẵn app (Bài 14) và giữ user data ngắn.

Hai điều nữa thấy được:

- Máy start lại từ pool chạy app ngay vì app là service systemd đã `enable`. User data **không chạy lại** khi máy start lại; việc gì phải làm mỗi lần start thì đặt trong service, không đặt trong user data.
- Xoá pool và giảm desired thì máy trong pool cũng đi qua hook lúc xoá (`Warmed:Terminating:Wait`).

#### 9. Cooldown và instance warmup

Hai khái niệm hay bị nhầm, cùng để tránh ASG thêm máy dồn dập khi máy vừa thêm chưa kịp gánh tải.

| | Cooldown | Instance warmup |
|---|---|---|
| Đặt ở đâu | ASG (`DefaultCooldown`, mặc định **300 giây**) hoặc từng simple policy | Từng policy (`EstimatedInstanceWarmup`) hoặc cả ASG (**default instance warmup**) |
| Áp dụng cho | **Simple scaling** | Target tracking, step scaling, instance refresh |
| Làm gì | Sau một lần scale, khoá policy, không phản ứng nữa tới hết cooldown | Máy mới chưa được tính vào số đo của nhóm tới hết warmup, nhưng policy vẫn phản ứng |
| Trong lab | `DefaultCooldown` = 300 (không ảnh hưởng vì không dùng simple) | Target tracking không đặt → thẻ policy ghi 300 giây; step-out đặt 60 |

AWS khuyên đặt **default instance warmup** ở mức ASG (thuộc tính `DefaultInstanceWarmup`, trong lab đang để trống) để mọi policy dùng chung một con số, bằng thời gian từ lúc máy chạy tới lúc app thật sự phục vụ tốt.

#### 10. Làm bằng Terraform

##### 10.1. Code

Thêm `scaling.tf` vào stack `infra/asg`:

```hcl
# Bài 19: ASG tự co giãn theo số request mỗi máy
resource "aws_autoscaling_policy" "req_per_target" {
  name                   = "tf-req-per-target"
  autoscaling_group_name = aws_autoscaling_group.api.name
  policy_type            = "TargetTrackingScaling"

  # Máy mới cần 60 giây khởi động trước khi số liệu của nó được tính vào
  estimated_instance_warmup = 60

  target_tracking_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ALBRequestCountPerTarget"
      # Dạng app/<tên-alb>/<id>/targetgroup/<tên-tg>/<id>
      resource_label = "${aws_lb.api.arn_suffix}/${aws_lb_target_group.api.arn_suffix}"
    }
    target_value     = var.target_requests_per_instance
    disable_scale_in = false
  }
}

# Lịch cố định: tăng lên 3 máy lúc 08:00 giờ Việt Nam các ngày trong tuần, về 2 lúc 20:00
resource "aws_autoscaling_schedule" "workday_up" {
  scheduled_action_name  = "tf-workday-up"
  autoscaling_group_name = aws_autoscaling_group.api.name
  recurrence             = "0 8 * * MON-FRI"
  time_zone              = "Asia/Ho_Chi_Minh"
  min_size               = 3
  max_size               = -1 # -1: giữ nguyên giá trị đang có
  desired_capacity       = -1
}

resource "aws_autoscaling_schedule" "workday_down" {
  scheduled_action_name  = "tf-workday-down"
  autoscaling_group_name = aws_autoscaling_group.api.name
  recurrence             = "0 20 * * MON-FRI"
  time_zone              = "Asia/Ho_Chi_Minh"
  min_size               = 2
  max_size               = -1
  desired_capacity       = -1
}

# Trước khi bỏ một máy: cho app 120 giây để làm nốt việc đang dở
resource "aws_autoscaling_lifecycle_hook" "drain" {
  name                   = "tf-drain-before-terminate"
  autoscaling_group_name = aws_autoscaling_group.api.name
  lifecycle_transition   = "autoscaling:EC2_INSTANCE_TERMINATING"
  heartbeat_timeout      = 120
  default_result         = "CONTINUE"
}
```

- `arn_suffix` của ALB và target group ghép lại thành đúng resource label, khỏi cắt chuỗi như mục 2.
- `aws_autoscaling_schedule`: ô nào không muốn đổi thì đặt **-1**. Bỏ trống thì provider hiểu là 0.
- Bài 18 đã thêm `ignore_changes = [desired_capacity]` vào ASG: không có dòng này, mỗi lần `apply` Terraform sẽ kéo desired về 2, đè lên việc target tracking vừa làm.

Thêm vào `variables.tf` và `outputs.tf`:

```hcl
variable "target_requests_per_instance" {
  description = "Số request mỗi phút trên một máy mà target tracking cố giữ."
  type        = number
  default     = 100
}
```

```hcl
output "scaling_policy_name" { value = aws_autoscaling_policy.req_per_target.name }
```

##### 10.2. Một lỗi thật: quên `-var`

Bài 18 deploy v2 bằng `terraform apply -var app_version=v2`. Lần này tôi chạy `terraform plan` mà quên `-var`:

```
  # aws_autoscaling_group.api will be updated in-place
  # aws_autoscaling_lifecycle_hook.drain will be created
  # aws_autoscaling_policy.req_per_target will be created
  # aws_autoscaling_schedule.workday_down will be created
  # aws_autoscaling_schedule.workday_up will be created
  # aws_launch_template.api will be updated in-place
Plan: 4 to add, 2 to change, 0 to destroy.
```

Đáng lẽ chỉ có "4 to add". Hai dòng "update in-place" là dấu hiệu: biến `app_version` quay về mặc định `v1`, user data đổi, launch template thành **version 3 chạy v1**, và khối `instance_refresh` của Bài 18 chạy refresh ngay. Mình apply rồi mới thấy, liền huỷ refresh:

```bash
aws autoscaling cancel-instance-refresh --auto-scaling-group-name todo-api-tf-asg
aws autoscaling describe-instance-refreshes --auto-scaling-group-name todo-api-tf-asg --max-records 1 \
  --query "InstanceRefreshes[0].[Status,StatusReason,PercentageComplete]" --output text
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-api-tf-asg \
  --query "AutoScalingGroups[0].Instances[].[InstanceId,LifecycleState,LaunchTemplate.Version]" --output text
```

```
{
    "InstanceRefreshId": "3754201d-4dfa-43e9-b542-1e83b9446a86"
}
Cancelled	Cancelled due to user request.	0
i-0cdaccd6064cb703c	Terminating	2
i-0d4ba0d66ad6fd3eb	Terminating	2
i-0eb6cf86869672e9e	InService	3
i-0fb95fc971fb5bdf4	InService	3
```

**Huỷ không có nghĩa là quay lại.** Refresh đã tạo 2 máy version 3 (lúc 09:06:21); huỷ xong ASG có 4 máy cho desired 2, nên nó bớt 2 máy, và chọn bớt **máy version cũ** (termination policy mặc định ưu tiên máy dùng launch template cũ, Bài 18 mục 7). Kết quả: toàn bộ máy chạy v1.

Hai máy bị xoá còn rơi vào hook `tf-drain-before-terminate` vừa tạo, mà không ai gọi `complete-lifecycle-action`:

```
09:07:11 ASG[ 703c:Terminating d3eb:Terminating 2e9e:InService bdf4:InService ] WARM[ ]
09:07:27 ASG[ 703c:Terminating:Wait d3eb:Terminating:Wait 2e9e:InService bdf4:InService ] WARM[ ]
09:09:02 ASG[ 703c:Terminating:Wait d3eb:Terminating:Wait 2e9e:InService bdf4:InService ] WARM[ ]
09:09:18 ASG[ 703c:Terminating:Proceed d3eb:Terminating:Proceed 2e9e:InService bdf4:InService ] WARM[ ]
```

Khoảng 120 giây (bằng heartbeat, script hỏi mỗi 15 giây nên không đo chính xác hơn được) rồi ASG tự đi tiếp với `CONTINUE`.

Sửa tận gốc: ghi giá trị vào `terraform.tfvars` để không phụ thuộc trí nhớ:

```hcl
app_version = "v2"
```

> Ba bài học: **đọc dòng `Plan:`** trước khi apply, thấy "change" ở chỗ không định đổi thì dừng lại; giá trị đã deploy thì ghi vào **file tfvars** (hoặc biến môi trường trong CI), đừng truyền tay; và **cancel instance refresh không đưa máy về bản cũ**: máy đã thay thì giữ nguyên. Muốn quay lại thì deploy lại bản cũ; nút **Start rollback** (Bài 18 mục 6.3) chỉ dùng được khi refresh còn đang chạy.

##### 10.3. Apply lại

```bash
terraform plan -out tfplan    # Plan: 0 to add, 2 to change, 0 to destroy.
terraform apply tfplan
```

```
aws_launch_template.api: Modifying... [id=lt-05283f89d4c0c1c35]
aws_launch_template.api: Modifications complete after 6s [id=lt-05283f89d4c0c1c35]
aws_autoscaling_group.api: Modifying... [id=todo-api-tf-asg]
aws_autoscaling_group.api: Modifications complete after 1s [id=todo-api-tf-asg]

Apply complete! Resources: 0 added, 2 changed, 0 destroyed.

Outputs:

api_url = "http://todo-asg-tf-alb-1882429277.ap-southeast-1.elb.amazonaws.com"
asg_name = "todo-api-tf-asg"
launch_template_version = 4
scaling_policy_name = "tf-req-per-target"
target_group_arn = "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tf-tg/da0e728cf551e071"
```

Launch template version 4 (nội dung v2) và một instance refresh mới. `curl` mỗi nửa giây trong lúc đó:

```bash
aws autoscaling describe-instance-refreshes --auto-scaling-group-name todo-api-tf-asg --max-records 1 \
  --query "InstanceRefreshes[0].[InstanceRefreshId,Status,StartTime,EndTime]" --output text
```

```
0c723b82-6360-4f56-8f7f-35ceb1cefe92	Successful	2026-12-09T09:10:31.648000+00:00	2026-12-09T09:15:12+00:00
```

| | Kết quả |
|---|---|
| Request | 474, **tất cả 200**: 111 trả v1, 363 trả v2 |
| v2 đầu tiên / v1 cuối cùng | 09:10:50 / 09:11:52 |
| Thời gian refresh | 4 phút 41 giây (Bài 18 khoảng 3,5 phút) |

Refresh lâu hơn Bài 18 vì mỗi máy cũ phải nằm 120 giây ở hook `tf-drain-before-terminate`. Đó là cái giá của hook: an toàn hơn cho việc đang dở, nhưng chậm hơn khi deploy.

Kiểm tra những gì Terraform tạo:

```bash
ASG=todo-api-tf-asg
aws autoscaling describe-policies --auto-scaling-group-name $ASG \
  --query "ScalingPolicies[].[PolicyName,PolicyType,EstimatedInstanceWarmup,TargetTrackingConfiguration.TargetValue]" --output text
aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking-$ASG \
  --query "MetricAlarms[].[ComparisonOperator,Threshold,EvaluationPeriods,StateValue]" --output text
aws autoscaling describe-scheduled-actions --auto-scaling-group-name $ASG \
  --query "ScheduledUpdateGroupActions[].[ScheduledActionName,Recurrence,TimeZone,StartTime,MinSize,MaxSize,DesiredCapacity]" --output text
aws autoscaling describe-lifecycle-hooks --auto-scaling-group-name $ASG \
  --query "LifecycleHooks[].[LifecycleHookName,LifecycleTransition,HeartbeatTimeout,DefaultResult]" --output text
```

```
tf-req-per-target	TargetTrackingScaling	60	100.0
GreaterThanThreshold	100.0	3	OK
LessThanThreshold	70.0	15	ALARM
tf-workday-down	0 20 * * MON-FRI	Asia/Ho_Chi_Minh	2026-12-09T13:00:00+00:00	2	None	None
tf-workday-up	0 8 * * MON-FRI	Asia/Ho_Chi_Minh	2026-12-10T01:00:00+00:00	3	None	None
tf-drain-before-terminate	autoscaling:EC2_INSTANCE_TERMINATING	120	CONTINUE
```

- `AlarmLow` đang `ALARM` vì không có tải, nhưng ASG đã ở min 2 nên không bớt được nữa. Đây là trạng thái bình thường lúc vắng khách.
- Max/desired của hai schedule là `None`: giữ nguyên, đúng ý `-1`.
- Lịch 20 giờ chạy lần tới lúc 13:00 UTC hôm nay, lịch 8 giờ lúc 01:00 UTC ngày mai.

Phần scale out/in theo tải tôi đã thử bằng CLI ở mục 3 và không lặp lại với Terraform: cùng loại policy, cùng số đo, cùng đích.

#### 11. Kiểm tra: ASG co giãn có đúng không

##### 11.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Policy | `describe-policies --query "ScalingPolicies[].[PolicyName,PolicyType,TargetTrackingConfiguration.TargetValue]"` | Một target tracking với đích hợp lý; không có nhiều policy giành nhau |
| Min / max | `describe-auto-scaling-groups --query "AutoScalingGroups[0].[MinSize,MaxSize]"` | Max đủ cao cho giờ cao điểm, đủ thấp để chặn hoá đơn |
| Warmup | `… DefaultInstanceWarmup` và `EstimatedInstanceWarmup` | Bằng thời gian app thật sự sẵn sàng |
| Lịch | `describe-scheduled-actions` | Đúng `TimeZone`; lần chạy tới (`StartTime`) đúng giờ bạn nghĩ |
| Hook | `describe-lifecycle-hooks` | Heartbeat vừa đủ; có ai đó gọi `complete-lifecycle-action` |

##### 11.2. Hỏi AWS

| Kiểm tra | Nơi xem | Kết quả đúng |
|---|---|---|
| Alarm của target tracking có số liệu | `describe-alarms --alarm-name-prefix TargetTracking-` | `OK` hoặc `ALARM`, không kẹt `INSUFFICIENT_DATA` lâu (kẹt = số đo sai hoặc không có request) |
| Lý do thêm/bớt máy | `describe-scaling-activities`, tab **Activity** | Cause ghi đúng alarm và policy |
| Không dao động | Activity trong một ngày | Không có thêm-bớt-thêm-bớt liên tục |
| Máy không kẹt ở `*:Wait` | `describe-auto-scaling-groups … Instances[].LifecycleState`, `describe-warm-pool` | Chỉ ở `Wait` trong thời gian bạn dự tính |

##### 11.3. Thử thật

| Thử | Cách | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| Scale out | Bắn tải vượt đích (mục 3.3) | Vài phút sau desired tăng, không có lỗi 5xx | Alarm `INSUFFICIENT_DATA`: sai resource label; max đã chạm trần |
| Scale in | Dừng tải, chờ 15 phút trở lên | Bớt từng máy, không dưới min | Không còn request nào thì không có số đo (mục 3.4); hoặc scale in đang bị tắt |
| Step | Tải vượt nhiều | Thêm đúng số máy của bước | Khoảng của bước tính nhầm theo giá trị tuyệt đối thay vì so với ngưỡng |
| Lịch | Đặt action `Once` vài phút tới | Chạy đúng giờ, rồi biến mất | Nhầm UTC và giờ địa phương |
| Hook | Thêm/bớt một máy | Máy ở `*:Wait` rồi đi tiếp | Máy không có quyền gọi API; không có đường ra Internet/endpoint |

#### Dọn tài nguyên

**Phần CLI** (mục 3–8): xoá alarm tự tạo, policy, scheduled action, hook; warm pool đã xoá ở mục 8.4.

```bash
aws cloudwatch delete-alarms --alarm-names todo-asg-req-high && echo OK
aws autoscaling delete-policy --auto-scaling-group-name $ASG --policy-name step-out && echo OK
aws autoscaling delete-scheduled-action --auto-scaling-group-name $ASG --scheduled-action-name workday-morning && echo OK
for h in on-launch on-terminate; do aws autoscaling delete-lifecycle-hook --auto-scaling-group-name $ASG --lifecycle-hook-name $h && echo OK; done
aws autoscaling set-desired-capacity --auto-scaling-group-name $ASG --desired-capacity 2 && echo OK
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names $ASG \
  --query "AutoScalingGroups[0].[MinSize,DesiredCapacity,MaxSize,WarmPoolConfiguration]" --output text
aws autoscaling describe-policies --auto-scaling-group-name $ASG --query "length(ScalingPolicies)"
aws autoscaling describe-lifecycle-hooks --auto-scaling-group-name $ASG --query "length(LifecycleHooks)"
aws autoscaling describe-scheduled-actions --auto-scaling-group-name $ASG --query "length(ScheduledUpdateGroupActions)"
```

```
OK
OK
OK
OK
OK
OK
2	2	4	None
0
0
0
```

**Stack `infra/asg`**: hết dùng, xoá luôn. Khi cần ALB và ASG lại thì `terraform apply` là có.

```bash
terraform destroy
```

```
aws_autoscaling_lifecycle_hook.drain: Destruction complete after 0s
aws_autoscaling_schedule.workday_up: Destruction complete after 0s
aws_autoscaling_schedule.workday_down: Destruction complete after 0s
aws_autoscaling_policy.req_per_target: Destruction complete after 1s
aws_lb.api: Destruction complete after 8s
aws_autoscaling_group.api: Destruction complete after 1m9s
...
Destroy complete! Resources: 15 destroyed.
```

Terraform xoá hook, lịch và policy trước, rồi mới xoá ASG (mất hơn 1 phút vì phải tắt hết máy). Kiểm tra không còn gì:

```bash
aws elbv2 describe-load-balancers --query "length(LoadBalancers)"
aws elbv2 describe-target-groups --query "length(TargetGroups)"
aws autoscaling describe-auto-scaling-groups --query "length(AutoScalingGroups)"
aws ec2 describe-launch-templates --query "length(LaunchTemplates)"
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query "length(Reservations[].Instances[])"
aws cloudwatch describe-alarms --query "length(MetricAlarms)"
aws ec2 describe-volumes --query "length(Volumes)"
```

Tất cả trả về `0`. Có thêm `stopped` trong bộ lọc máy: máy warm pool bị bỏ quên vẫn tốn tiền ổ đĩa.

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| Policy, alarm, scheduled action, hook, warm pool tạo bằng CLI | Đã xoá | Alarm: rất ít; warm pool: ổ EBS của các máy đang stop |
| Stack `infra/asg` | Đã xoá | Có: ALB, IPv4 và máy |
| Stack `network` | Giữ | Không |

#### Tóm tắt

- ASG đổi desired bằng bốn cách: **tay**, **dynamic** (target tracking, step, simple), **scheduled**, **predictive**. Dùng chung được; desired luôn trong `[min, max]`.
- **Target tracking** là lựa chọn mặc định: chọn số đo và đích, AWS tạo hai alarm. Trong lab: alarm cao 3 phút, alarm thấp 15 phút, ngưỡng thấp tự chỉnh theo số máy. Scale out mất khoảng 5 phút tính từ lúc tải tăng; scale in bớt từng máy. 6.950 request qua mọi lần thêm/bớt máy, không request nào lỗi.
- API sau ALB: scale theo **request count per target** thường đúng hơn CPU. Không có request nào thì không có số đo: alarm kẹt `INSUFFICIENT_DATA`.
- **Step scaling**: bạn tự tạo alarm và đặt mức; khoảng của mức tính so với ngưỡng. **Simple scaling** bị khoá bởi **cooldown**; tránh dùng.
- **Scheduled**: đặt múi giờ thật; đi cùng target tracking thì đổi **min**, không đổi desired. Action `Once` chạy xong tự mất.
- **Predictive**: cần lịch sử, chạy thử ở chế độ chỉ dự báo trước, dùng cùng target tracking.
- **Lifecycle hook** giữ máy ở `Pending:Wait` / `Terminating:Wait` tới khi có `complete-lifecycle-action` hoặc hết heartbeat (rồi theo default result). Mỗi lần thêm/bớt máy và mỗi lần instance refresh chậm thêm đúng bằng thời gian giữ.
- **Warm pool** giữ máy đã cài sẵn ở trạng thái stop. Nó chỉ đáng dùng khi máy mới cần vài phút để sẵn sàng; app của ta khởi động trong 30 giây, nên có hay không có warm pool thì máy mới vẫn mất khoảng 39 giây.
- Terraform: `aws_autoscaling_policy`, `aws_autoscaling_schedule` (ô không đổi đặt -1), `aws_autoscaling_lifecycle_hook`; nhớ `ignore_changes = [desired_capacity]`, ghi giá trị đã deploy vào tfvars, và đọc kỹ dòng `Plan:`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Giữ CPU trung bình khoảng 50%", "đơn giản nhất, ít cấu hình nhất" | **Target tracking** |
| "Scale worker theo số message trong SQS" | Target tracking trên **custom metric backlog per instance** (số message chờ / số máy) |
| "Tải tăng mạnh vào 9 giờ sáng mỗi ngày, biết trước" | **Scheduled scaling** (hoặc predictive) |
| "Tải lặp lại theo ngày/tuần, máy khởi động lâu, muốn có máy trước khi tải tới" | **Predictive scaling** |
| "Thêm 1 máy khi CPU > 60%, thêm 3 máy khi CPU > 80%" | **Step scaling** |
| "Policy phản ứng chậm vì phải chờ 300 giây giữa các lần" | Đang dùng **simple scaling + cooldown**; chuyển sang step hoặc target tracking |
| "Chạy script/đẩy log lên S3 trước khi máy bị scale in xoá" | **Lifecycle hook** `EC2_INSTANCE_TERMINATING` |
| "Cài phần mềm, chờ cấu hình xong rồi mới cho máy nhận traffic" | **Lifecycle hook** `EC2_INSTANCE_LAUNCHING` |
| "App mất 10 phút để khởi động, scale out quá chậm" | **Warm pool** (hoặc AMI có sẵn app, predictive) |
| "Máy mới làm số đo dao động, ASG thêm máy quá tay" | **Instance warmup** |
| "Máy đang chạy job dài không được bị xoá khi scale in" | **Scale-in protection** hoặc lifecycle hook |

#### Câu hỏi ôn tập

**Câu 1.** Một nhóm worker trong ASG đọc message từ hàng đợi SQS. Số message tăng giảm thất thường trong ngày. Cần ASG tự scale để mỗi máy xử lý khoảng 50 message đang chờ. Cách nào phù hợp nhất?

- A. Target tracking trên CPU trung bình 50%.
- B. Tạo custom metric "số message chờ chia cho số máy", dùng target tracking với đích 50.
- C. Scheduled scaling mỗi giờ.
- D. Simple scaling theo `ApproximateNumberOfMessagesVisible` với cooldown 300 giây.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đây là cách AWS hướng dẫn cho worker đọc SQS: số message chờ trên mỗi máy (backlog per instance) phản ánh đúng việc mỗi máy phải làm. A: worker có thể chờ I/O, CPU không phản ánh hàng đợi. C: tải không theo giờ. D: số message tổng không tính tới số máy, và simple scaling bị khoá bởi cooldown.
</details>

**Câu 2.** Một trang thương mại điện tử có lượng truy cập tăng gấp ba từ 11 giờ tới 13 giờ mỗi ngày, rất đều. Target tracking đã bật nhưng khách vẫn bị chậm trong 5–10 phút đầu mỗi đợt. Cách sửa ít công nhất?

- A. Tăng max size.
- B. Thêm scheduled action tăng min (hoặc dùng predictive scaling) trước 11 giờ.
- C. Đổi sang simple scaling.
- D. Giảm target value của target tracking xuống thật thấp cả ngày.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Target tracking chỉ phản ứng **sau** khi tải đã tăng và alarm đủ thời gian (lab: khoảng 5 phút). Tải biết trước thì tăng máy trước bằng scheduled hoặc predictive. A không làm máy lên sớm hơn. C chậm hơn. D tốn tiền cả ngày.
</details>

**Câu 3.** Trước khi một máy bị ASG xoá khi scale in, ứng dụng cần đẩy file log còn lại lên S3, mất khoảng 2 phút. Cách nào?

- A. Tăng deregistration delay của target group lên 120 giây.
- B. Lifecycle hook `EC2_INSTANCE_TERMINATING`, máy gọi `complete-lifecycle-action` khi đẩy log xong.
- C. Bật scale-in protection cho mọi máy.
- D. Đặt cooldown 120 giây.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Hook giữ máy ở `Terminating:Wait` để làm việc; đặt heartbeat lớn hơn 2 phút một chút cho an toàn. A chỉ chờ request đang dở, không chạy được việc của bạn. C làm ASG không bao giờ scale in được. D không liên quan.
</details>

**Câu 4.** Một ASG dùng simple scaling: thêm 1 máy khi CPU > 70%. Khi tải tăng rất mạnh, ASG chỉ thêm 1 máy mỗi 5 phút. Cách nào giúp phản ứng nhanh và mạnh hơn?

- A. Đổi sang step scaling với nhiều mức (ví dụ thêm 1, 2, 4 máy tuỳ mức vượt) hoặc target tracking.
- B. Tăng min size lên bằng max.
- C. Thêm scheduled action mỗi 5 phút.
- D. Giảm health check grace period.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Simple scaling bị khoá bởi cooldown (mặc định 300 giây) sau mỗi lần chạy. Step scaling thêm nhiều máy một lần khi vượt nhiều và không bị khoá như vậy; target tracking tự tính số máy cần. B tốn tiền thường xuyên. C, D không giải quyết.
</details>

**Câu 5.** Máy của một ASG cần khoảng 8 phút để cài đặt và nạp dữ liệu trước khi phục vụ được. Đợt tăng tải bất ngờ làm khách chờ lâu. Đội muốn scale out nhanh mà không trả tiền cho nhiều máy chạy sẵn. Chọn gì?

- A. Warm pool trạng thái Stopped (hoặc Hibernated), dùng lifecycle hook chờ cài xong trước khi máy vào pool.
- B. Tăng min size gấp đôi.
- C. Giảm instance warmup xuống 0.
- D. Simple scaling với cooldown 0.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Máy trong warm pool đã cài đặt xong và đang stop, nên chỉ phải trả tiền ổ đĩa; khi cần thì bật lên nhanh hơn nhiều so với tạo mới. Lab cho thấy warm pool không giúp gì khi máy khởi động chỉ 30 giây, nhưng với 8 phút thì khác hẳn. B tốn tiền. C, D không làm máy sẵn sàng nhanh hơn.
</details>

Bài 20 rời EC2 để sang **Route 53**: tạo hosted zone cho tên miền thật, các loại bản ghi (A, AAAA, CNAME, alias), để người dùng gõ một tên dễ nhớ thay cho cái tên dài kiểu `todo-asg-tf-alb-1882429277.ap-southeast-1.elb.amazonaws.com`.
