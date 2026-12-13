---
layout: post
title:  "238. AWS cho backend developer (Bài 15: EC2 phần 4: trả ít tiền hơn với Savings Plans và Spot, Elastic IP, placement group)."
date:   2026-11-30 10:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2, Spot, Savings Plans, Reserved Instances, Elastic IP, Placement Group, FIS, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 15
---
Từ Bài 12 tới giờ, mọi máy đều chạy kiểu **On-Demand**: bật máy lúc nào thì trả tiền từ lúc đó, tắt máy là ngừng trả. Kiểu này dễ hiểu và hợp với lab, nhưng là cách **đắt nhất** để chạy một máy lâu dài. Bài này trả lời bốn câu hỏi còn lại của phần EC2:

1. Máy chạy suốt năm thì có cách nào rẻ hơn? (**Savings Plans**, **Reserved Instances**)
2. Việc chạy xong lúc nào cũng được, bị dừng giữa chừng cũng không sao, thì rẻ được tới đâu? (**Spot**)
3. Làm sao giữ một IP public không đổi khi stop rồi start lại máy? (**Elastic IP**)
4. Muốn các máy nằm sát nhau cho nhanh, hoặc nằm xa nhau cho an toàn? (**placement group**)

> **Trong bài này**
> - Bạn sẽ làm được: so sánh giá thật của On-Demand, Savings Plans, Reserved Instances, Spot cho cùng một loại máy; chạy máy Spot bằng console, CLI và Terraform; **giả lập AWS thu hồi máy Spot** để xem thông báo 2 phút trông thế nào; gắn Elastic IP và kiểm chứng IP vẫn giữ nguyên sau khi stop rồi start lại máy; tạo ba kiểu placement group và gặp lỗi khi chọn sai loại máy; dọn sạch toàn bộ tài nguyên EC2 của bốn bài.
> - Lab: 60 phút. Chi phí: khoảng **0,12 USD**. Phần lớn là một lần chạy AWS FIS (0,10 USD mỗi action-phút); máy Spot và hai máy trong placement group chỉ chạy vài phút. Bài này **không mua** Savings Plans hay Reserved Instances: chúng là cam kết trả tiền 1 hoặc 3 năm.
> - Đề thi SAA-C03: D4 (tối ưu chi phí) rất nặng phần này: chọn cách mua theo kiểu tải. D2 và D3: placement group, Spot cho tải chịu được gián đoạn.

> **Thuật ngữ trong bài**
> - **On-Demand**: trả theo giây, không cam kết. Giá niêm yết.
> - **Savings Plans**: cam kết chi một số **USD mỗi giờ** trong 1 hoặc 3 năm, đổi lại giá rẻ hơn.
> - **Reserved Instance (RI)**: cam kết dùng **một loại máy cụ thể** trong 1 hoặc 3 năm. Kiểu cũ hơn Savings Plans.
> - **Spot**: máy chạy trên phần dung lượng AWS đang để trống, rẻ hơn nhiều, nhưng AWS **lấy lại được** sau khi báo trước 2 phút.
> - **Elastic IP (EIP)**: IPv4 public thuộc về tài khoản của bạn, gắn vào máy nào tuỳ bạn, không đổi khi stop rồi start lại máy.
> - **Placement group**: chỉ dẫn cho AWS đặt các máy gần nhau hoặc tách xa nhau trên phần cứng.
> - **AWS FIS** (Fault Injection Service): dịch vụ tạo sự cố có kiểm soát, ở đây dùng để giả lập Spot bị thu hồi.

#### 1. Một máy, nhiều cách trả tiền

##### 1.1. Giá thật cho `m7g.large`

Lấy `m7g.large` (2 vCPU, 8 GiB RAM, Linux, Singapore) làm ví dụ. Giá lấy từ ba API của AWS:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
# Spot: giá hiện tại ở từng AZ
aws ec2 describe-spot-price-history --instance-types t4g.micro m7g.large c7g.xlarge --product-descriptions "Linux/UNIX" \
  --start-time $(date -u +%Y-%m-%dT%H:%M:%S) \
  --query "sort_by(SpotPriceHistory,&InstanceType)[].[InstanceType,AvailabilityZone,SpotPrice,Timestamp]" --output table
# Savings Plans: giá theo giờ khi cam kết, trả hằng tháng (No Upfront)
for T in Compute EC2Instance; do
  aws savingsplans describe-savings-plans-offering-rates --region us-east-1 \
    --savings-plan-types $T --savings-plan-payment-options "No Upfront" --products EC2 --service-codes AmazonEC2 \
    --filters name=region,values=ap-southeast-1 name=instanceType,values=m7g.large name=tenancy,values=shared name=productDescription,values=Linux/UNIX \
    --query "searchResults[?contains(usageType,'BoxUsage')].[savingsPlanOffering.planType,savingsPlanOffering.durationSeconds,rate,usageType]" --output text
done
```

```
----------------------------------------------------------------------------
|                         DescribeSpotPriceHistory                         |
+------------+-------------------+-----------+-----------------------------+
|  c7g.xlarge|  ap-southeast-1a  |  0.094600 |  2026-12-08T15:00:00+00:00  |
|  c7g.xlarge|  ap-southeast-1c  |  0.103800 |  2026-12-08T14:00:00+00:00  |
|  c7g.xlarge|  ap-southeast-1b  |  0.092900 |  2026-12-08T11:00:00+00:00  |
|  m7g.large |  ap-southeast-1a  |  0.061500 |  2026-12-08T17:00:00+00:00  |
|  m7g.large |  ap-southeast-1c  |  0.060400 |  2026-12-08T16:00:00+00:00  |
|  m7g.large |  ap-southeast-1b  |  0.059000 |  2026-12-08T15:00:00+00:00  |
|  t4g.micro |  ap-southeast-1a  |  0.004600 |  2026-12-08T17:00:00+00:00  |
|  t4g.micro |  ap-southeast-1c  |  0.004000 |  2026-12-08T14:00:00+00:00  |
|  t4g.micro |  ap-southeast-1b  |  0.003900 |  2026-12-08T13:00:00+00:00  |
+------------+-------------------+-----------+-----------------------------+
Compute	31536000	0.076	APS1-BoxUsage:m7g.large
Compute	94608000	0.0517	APS1-BoxUsage:m7g.large
EC2Instance	94608000	0.0463	APS1-BoxUsage:m7g.large
EC2Instance	31536000	0.0675	APS1-BoxUsage:m7g.large
```

`31536000` giây là 1 năm, `94608000` là 3 năm. Mỗi AZ có giá Spot riêng, và giá Spot chỉ đổi vài lần mỗi ngày (cột thời gian).

<details markdown="1">
<summary>Giá Reserved Instances từ Pricing API (đủ 12 tổ hợp)</summary>

```bash
aws pricing get-products --region us-east-1 --service-code AmazonEC2 --filters \
  Type=TERM_MATCH,Field=instanceType,Value=m7g.large Type=TERM_MATCH,Field=regionCode,Value=ap-southeast-1 \
  Type=TERM_MATCH,Field=operatingSystem,Value=Linux Type=TERM_MATCH,Field=tenancy,Value=Shared \
  Type=TERM_MATCH,Field=preInstalledSw,Value=NA Type=TERM_MATCH,Field=capacitystatus,Value=Used \
  --query 'PriceList[0]' --output text | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
rows=[]
for t in d["terms"].get("Reserved",{}).values():
    a=t["termAttributes"]; hr=0; up=0
    for p in t["priceDimensions"].values():
        v=float(p["pricePerUnit"]["USD"])
        if p["unit"]=="Hrs": hr=v
        else: up=v
    yrs=int(a["LeaseContractLength"][0]); eff=hr+up/(yrs*8760)
    rows.append((a["OfferingClass"],a["LeaseContractLength"],a["PurchaseOption"],up,hr,eff))
for r in sorted(rows): print("%-11s %-4s %-16s upfront=%8.0f hourly=%.4f effective=%.4f (%.0f%% off)"%(r+(100*(1-r[5]/0.102),)))
'
```

```
convertible 1yr  All Upfront      upfront=     621 hourly=0.0000 effective=0.0709 (30% off)
convertible 1yr  No Upfront       upfront=       0 hourly=0.0760 effective=0.0760 (25% off)
convertible 1yr  Partial Upfront  upfront=     317 hourly=0.0362 effective=0.0724 (29% off)
convertible 3yr  All Upfront      upfront=    1233 hourly=0.0000 effective=0.0469 (54% off)
convertible 3yr  No Upfront       upfront=       0 hourly=0.0517 effective=0.0517 (49% off)
convertible 3yr  Partial Upfront  upfront=     629 hourly=0.0239 effective=0.0478 (53% off)
standard    1yr  All Upfront      upfront=     552 hourly=0.0000 effective=0.0630 (38% off)
standard    1yr  No Upfront       upfront=       0 hourly=0.0675 effective=0.0675 (34% off)
standard    1yr  Partial Upfront  upfront=     281 hourly=0.0321 effective=0.0642 (37% off)
standard    3yr  All Upfront      upfront=    1058 hourly=0.0000 effective=0.0403 (61% off)
standard    3yr  No Upfront       upfront=       0 hourly=0.0463 effective=0.0463 (55% off)
standard    3yr  Partial Upfront  upfront=     563 hourly=0.0214 effective=0.0428 (58% off)
```

`effective` = giá theo giờ + tiền trả trước chia đều cho số giờ của kỳ hạn. Phần trăm so với On-Demand 0,102 USD.
</details>

Gom lại:

| Cách mua | USD/giờ | Rẻ hơn On-Demand | Cam kết | Bị lấy lại? |
|---|---|---|---|---|
| **On-Demand** | 0,102 | | Không | Không |
| **Compute Savings Plan**, 1 năm, No Upfront | 0,076 | 25% | 1 năm, theo USD/giờ | Không |
| **EC2 Instance Savings Plan**, 1 năm, No Upfront | 0,0675 | 34% | 1 năm, một họ máy trong một region | Không |
| Compute Savings Plan, 3 năm, No Upfront | 0,0517 | 49% | 3 năm | Không |
| EC2 Instance Savings Plan, 3 năm, No Upfront | 0,0463 | 55% | 3 năm | Không |
| Standard RI, 3 năm, **All Upfront** | 0,0403 (trả trước 1.058 USD) | 61% | 3 năm, trả hết từ đầu | Không |
| **Spot** (AZ a/b/c lúc chạy lab) | 0,059–0,0615 | ~40% | Không | **Có**, báo trước 2 phút |

Hai điều rút ra từ bảng:

- Giá của **Compute Savings Plan trùng đúng với Convertible RI**, giá của **EC2 Instance Savings Plan trùng đúng với Standard RI** (cùng kỳ hạn, cùng cách trả). Savings Plans linh hoạt hơn mà không đắt hơn. Vì vậy với hệ thống mới, gần như luôn chọn Savings Plans.
- Mức giảm của Spot thay đổi theo loại máy và thời điểm. Với `m7g.large` lúc này khoảng 40%; với `t4g.micro` là 0,0039–0,0046 so với 0,0106, khoảng 57–63%. AWS quảng cáo "tới 90%" cho một số loại máy ít người dùng.

##### 1.2. Savings Plans và Reserved Instances khác nhau thế nào

**Billing and Cost Management → Savings Plans → Purchase Savings Plans**:

![Trang Purchase Savings Plans: thông báo Purchase Analyzer is now available; Savings Plans type có bốn lựa chọn: Compute Savings Plans (áp dụng cho EC2, Fargate, Lambda, bất kể region, họ máy, cỡ, tenancy, hệ điều hành) đang chọn, Database Savings Plans (Aurora, RDS, DynamoDB, ElastiCache và các dịch vụ database khác), EC2 Instance Savings Plans (trong một họ máy và region đã cam kết), SageMaker Savings Plans]({{ site.baseurl }}/assets/images/post_238/console-07-savings-plans-type.jpg)

![Phần tiếp theo: Term chọn kỳ hạn cam kết; Purchase commitment gồm Hourly commitment (số USD mỗi giờ, kèm liên kết bảng giá và gợi ý) và Payment option]({{ site.baseurl }}/assets/images/post_238/console-08-savings-plans-commitment.jpg)

| Ô | Nghĩa là gì | Chọn thế nào | Lưu ý |
|---|---|---|---|
| **Savings Plans type: Compute** | Giảm giá cho **mọi** EC2 (mọi họ, cỡ, region, hệ điều hành), cả **Fargate** và **Lambda** | Mặc định nên chọn | Đổi từ `m7g` sang `c7g`, từ Singapore sang Tokyo, từ EC2 sang container: vẫn được giảm |
| **EC2 Instance** | Chỉ một **họ máy trong một region** (ví dụ `m7g` ở Singapore), cỡ và hệ điều hành tuỳ ý | Khi chắc chắn không đổi họ máy | Rẻ hơn Compute khoảng 9 điểm phần trăm |
| **Database**, **SageMaker** | Tương tự cho database và SageMaker | | Database Savings Plans là loại mới |
| **Term** | 1 hoặc 3 năm | 1 năm nếu hệ thống còn đổi nhiều | 3 năm rẻ hơn hẳn, nhưng ít ai đoán đúng nhu cầu 3 năm |
| **Hourly commitment** | Số USD **mỗi giờ** bạn cam kết chi (theo giá Savings Plans), **dù có dùng hay không** | Bằng mức dùng **thấp nhất** đều đặn | Phần dùng vượt cam kết tính giá On-Demand. Dùng ít hơn cam kết vẫn trả đủ |
| **Payment option** | All Upfront, Partial Upfront, No Upfront | No Upfront nếu không muốn bỏ tiền trước | Trả trước càng nhiều càng rẻ thêm chút |

Ví dụ: hệ thống luôn có ít nhất 4 máy `m7g.large` chạy cả ngày. Cam kết Compute Savings Plan 1 năm 4 × 0,076 = **0,304 USD/giờ**. Giờ nào có máy thứ 5, máy đó tính On-Demand.

Reserved Instances vẫn còn và đề thi vẫn hỏi:

| | Standard RI | Convertible RI | Savings Plans |
|---|---|---|---|
| Cam kết theo | Loại máy, region, hệ điều hành, tenancy | Như Standard, nhưng **đổi** sang loại khác được | USD/giờ |
| Đổi loại máy | Chỉ đổi cỡ trong cùng họ (Linux, regional RI) | Đổi được, giá trị phải bằng hoặc cao hơn | Tự động |
| Bán lại khi không dùng | **Được**, trên Reserved Instance Marketplace | Không | Không |
| Giữ chỗ (capacity) | Chỉ **zonal RI** (gắn một AZ) giữ chỗ | Như Standard | **Không giữ chỗ** |
| Dùng cho dịch vụ khác | Có RI riêng cho RDS, ElastiCache, OpenSearch, Redshift | | EC2, Fargate, Lambda (và Database/SageMaker plan) |

**Giữ chỗ** là chuyện khác với giảm giá. Savings Plans và RI regional chỉ giảm giá; ngày AZ hết máy `m7g.large` thì vẫn không tạo được. Muốn chắc chắn có máy (ví dụ cho đợt sale lớn), dùng **On-Demand Capacity Reservation**: đặt chỗ theo AZ, trả giá On-Demand dù có chạy máy hay không, huỷ bất cứ lúc nào, và kết hợp được với Savings Plans để được giảm giá.

Còn hai lựa chọn liên quan tới **phần cứng riêng**:

| | Dedicated Instance | Dedicated Host |
|---|---|---|
| Là gì | Máy của bạn chạy trên phần cứng không chung với tài khoản khác | Bạn thuê **nguyên một máy chủ vật lý** |
| Thấy được socket, core | Không | **Có** |
| Dùng khi | Quy định yêu cầu không chung phần cứng | **Bản quyền phần mềm tính theo socket/core** (Windows Server, SQL Server, Oracle), hoặc quy định chặt hơn |

##### 1.3. Chọn gì cho tải nào

| Kiểu tải | Cách mua |
|---|---|
| Lab, thử nghiệm, tải ngắn không đoán trước | On-Demand |
| Phần nền chạy 24/7 cả năm (web, API, database tự chạy) | **Savings Plans** (hoặc RI) |
| Việc chịu được bị dừng: batch, xử lý ảnh/video, CI, phân tích dữ liệu, máy phụ trong Auto Scaling | **Spot** |
| Cần chắc chắn có máy ở một AZ vào một thời điểm | On-Demand Capacity Reservation |
| Bản quyền theo core, yêu cầu phần cứng riêng | Dedicated Host |

Thực tế thường trộn: Savings Plans cho phần nền, On-Demand cho phần đỉnh, Spot cho phần chịu được gián đoạn. Auto Scaling Group (Bài 18) trộn sẵn On-Demand và Spot trong một nhóm.

#### 2. Spot: rẻ nhưng có thể bị lấy lại

AWS luôn để dư máy ở mỗi AZ. Spot cho bạn dùng phần dư đó với giá thấp. Khi khách On-Demand cần lại phần dung lượng đó, AWS **thu hồi** máy Spot: báo trước **2 phút**, rồi terminate máy (hoặc stop máy, hay hibernate, tuỳ cấu hình).

Hai điều cần biết:

- **Giá Spot đổi chậm**, theo cung cầu dài hạn của từng loại máy ở từng AZ, không còn đấu giá như trước đây. Máy Spot bị thu hồi chủ yếu vì **AWS cần lại dung lượng**, không phải vì ai trả giá cao hơn.
- **Giá trần** mặc định là giá On-Demand. Bạn trả **giá Spot hiện tại**, không phải giá trần. Đặt giá trần thấp hơn chỉ làm tăng khả năng bị thu hồi.

##### 2.1. Xem giá Spot trên console

**EC2 → Spot Requests → Pricing history**:

![Hộp thoại Spot Instance pricing history: Graph theo Availability Zones, Instance type m7g.large, Platform Linux/UNIX, Date range 3 months; biểu đồ giá từ tháng 9 tới tháng 12: đường On-Demand phẳng ở khoảng 0,10 USD, ba đường giá Spot của apse1-az1 (ap-southeast-1a), apse1-az2 (ap-southeast-1b), apse1-az3 (ap-southeast-1c) dao động quanh 0,05–0,06 USD; AZ b có đoạn thấp hơn hẳn vào tháng 9 và 10]({{ site.baseurl }}/assets/images/post_238/console-06-spot-pricing-history.jpg)

Ba tháng, giá Spot của `m7g.large` gần như phẳng ở khoảng 0,06 USD, AZ b có lúc chỉ 0,045 USD. Giá ổn định không có nghĩa là không bị thu hồi; tần suất thu hồi xem ở **Spot Instance Advisor** (trang web của AWS), tính theo phần trăm mỗi tháng.

##### 2.2. Tạo máy Spot trên console

Trong form **Launch instance** (Bài 12, mục 4.6), **Advanced details → Purchasing option**:

![Purchasing option với ba lựa chọn: None (mặc định On-Demand), Interruptible Capacity Reservations, Spot instances (đang chọn, Request Spot Instances at the Spot price, capped at the On-Demand price); liên kết Discard Spot instance options; Spot Instance Options: Maximum price chọn No maximum price (capped at the On-Demand price) hoặc Set your maximum price (per instance/hour); Request type Select; Valid to No request expiry date]({{ site.baseurl }}/assets/images/post_238/console-01-purchasing-spot.jpg)

![Request type đã chọn Persistent, Valid to No request expiry date, danh sách Interruption behavior mở ra gồm Hibernate, Stop, Terminate]({{ site.baseurl }}/assets/images/post_238/console-02-spot-options.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Purchasing option: Spot instances** | Chạy máy này bằng Spot | Chọn | |
| **Maximum price** | Giá trần mỗi giờ. *No maximum price* = trần là giá On-Demand | No maximum price | Gần như không bao giờ: AWS khuyên để mặc định |
| **Request type: One-time** | Bị thu hồi là xong, yêu cầu đóng lại | One-time | |
| **Request type: Persistent** | Bị thu hồi thì yêu cầu **vẫn mở**, AWS tạo lại máy khi có dung lượng | | Máy cần chạy lại khi có chỗ. Bắt buộc nếu muốn *Stop* hoặc *Hibernate* |
| **Valid to** | Hạn của yêu cầu persistent | Không hạn | |
| **Interruption behavior** | Khi thu hồi: **Terminate** (mặc định), **Stop** (giữ ổ EBS, chạy lại khi có chỗ), **Hibernate** (giữ cả RAM) | Terminate | Stop/Hibernate khi máy có trạng thái trên ổ cần giữ, và chỉ với Persistent |

*Interruptible Capacity Reservations* là lựa chọn mới (theo console: chạy máy trên các Capacity Reservation loại có thể bị lấy lại). Bài này không dùng; đề SAA-C03 chưa hỏi.

Bài này không bấm Launch trên console; lab chạy bằng CLI.

##### 2.3. Tạo máy Spot bằng CLI

So với lệnh tạo máy ở Bài 13 chỉ thêm `--instance-market-options`:

```bash
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=todo-api-sg --query "SecurityGroups[0].GroupId" --output text)
date +%T
IS=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.micro \
  --subnet-id $PUB_A --security-group-ids $SG --iam-instance-profile Name=todo-api-ec2 \
  --instance-market-options 'MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate}' \
  --metadata-options HttpTokens=required \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=todo-spot},{Key=Project,Value=aws-lab}]' \
                       'ResourceType=spot-instances-request,Tags=[{Key=Name,Value=todo-spot},{Key=Project,Value=aws-lab}]' \
  --query "Instances[0].InstanceId" --output text)
echo $IS
aws ec2 wait instance-running --instance-ids $IS; date +%T
aws ec2 describe-instances --instance-ids $IS --query "Reservations[0].Instances[0].{Id:InstanceId,Type:InstanceType,Lifecycle:InstanceLifecycle,SpotRequest:SpotInstanceRequestId,AZ:Placement.AvailabilityZone,State:State.Name}"
SIR=$(aws ec2 describe-instances --instance-ids $IS --query "Reservations[0].Instances[0].SpotInstanceRequestId" --output text)
aws ec2 describe-spot-instance-requests --spot-instance-request-ids $SIR --query "SpotInstanceRequests[0].{Id:SpotInstanceRequestId,Type:Type,State:State,Status:Status.Code,Message:Status.Message,MaxPrice:SpotPrice,Behavior:InstanceInterruptionBehavior,Instance:InstanceId}"
```

```
00:41:54
i-0615460569c097e8f
00:42:12
```

```json
{
    "Id": "i-0615460569c097e8f",
    "Type": "t4g.micro",
    "Lifecycle": "spot",
    "SpotRequest": "sir-k1tgie3k",
    "AZ": "ap-southeast-1a",
    "State": "running"
}
{
    "Id": "sir-k1tgie3k",
    "Type": "one-time",
    "State": "active",
    "Status": "fulfilled",
    "Message": "Your Spot request is fulfilled.",
    "MaxPrice": "0.010600",
    "Behavior": "terminate",
    "Instance": "i-0615460569c097e8f"
}
```

| Tham số / trường | Nghĩa là gì | Giá trị trong lab | Khi nào nên đổi |
|---|---|---|---|
| `MarketType=spot` | Mua kiểu Spot | `spot` | |
| `SpotInstanceType` | `one-time` hoặc `persistent` (mục 2.2) | `one-time` | |
| `InstanceInterruptionBehavior` | `terminate`, `stop`, `hibernate` | `terminate` | |
| `MaxPrice` (không truyền) | Trần giá; trường `MaxPrice` trả về **0.010600** đúng bằng giá On-Demand của `t4g.micro` | Mặc định | |
| `Lifecycle: spot` | Cách phân biệt máy Spot với máy On-Demand (máy On-Demand không có trường này) | | |
| **Spot request** `sir-...` | Mỗi máy Spot đi kèm một yêu cầu. Yêu cầu `active` + `fulfilled` = đã có máy | | |

Máy chạy sau 18 giây, như máy On-Demand. Bên trong máy, metadata cho biết máy là Spot và chưa có thông báo nào (Bài 13, mục 6.2 cho hàm `ssm_run`):

```bash
I=$IS ssm_run 'T=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")' \
 'echo "instance-life-cycle: $(curl -s -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/instance-life-cycle)"' \
 'echo "spot/instance-action: HTTP $(curl -s -o /dev/null -w "%{http_code}" -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/spot/instance-action)"' \
 'echo "events/recommendations/rebalance: HTTP $(curl -s -o /dev/null -w "%{http_code}" -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/events/recommendations/rebalance)"'
```

```
instance-life-cycle: spot
spot/instance-action: HTTP 404
events/recommendations/rebalance: HTTP 404
```

Hai đường dẫn metadata quan trọng nhất của máy Spot:

| Đường dẫn | Khi nào có nội dung | App nên làm gì |
|---|---|---|
| `spot/instance-action` | Khi AWS **đã quyết định thu hồi**: còn 2 phút | Ngừng nhận việc mới, lưu tiến độ, đẩy việc dang dở về hàng đợi, rút khỏi load balancer |
| `events/recommendations/rebalance` | Khi máy có **nguy cơ cao** bị thu hồi, thường **sớm hơn** 2 phút | Chủ động tạo máy thay thế ở chỗ khác. Auto Scaling làm việc này qua tính năng *Capacity Rebalancing* |

404 nghĩa là chưa có thông báo.

##### 2.4. Giả lập AWS thu hồi máy Spot

Không thể chờ AWS thu hồi thật. **AWS FIS** có sẵn hành động `aws:ec2:send-spot-instance-interruptions`: gửi đúng thông báo như thật, rồi thu hồi máy. FIS cần một role để thay bạn tác động lên EC2:

```bash
ACC=$(aws sts get-caller-identity --query Account --output text)
cat > fis-trust.json <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"fis.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF
aws iam create-role --role-name fis-spot-lab --assume-role-policy-document file://fis-trust.json \
  --tags Key=Project,Value=aws-lab --query Role.Arn --output text
aws iam attach-role-policy --role-name fis-spot-lab \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSFaultInjectionSimulatorEC2Access && echo attached
```

```
arn:aws:iam::111122223333:role/fis-spot-lab
attached
```

Mẫu thí nghiệm (**experiment template**): chọn máy, chọn hành động, báo trước 2 phút:

```bash
cat > fis-template.json <<EOF
{
  "description": "Interrupt todo-spot with a 2-minute notice",
  "roleArn": "arn:aws:iam::${ACC}:role/fis-spot-lab",
  "stopConditions": [{"source": "none"}],
  "targets": {
    "spot": {
      "resourceType": "aws:ec2:spot-instance",
      "resourceArns": ["arn:aws:ec2:ap-southeast-1:${ACC}:instance/${IS}"],
      "selectionMode": "ALL"
    }
  },
  "actions": {
    "interrupt": {
      "actionId": "aws:ec2:send-spot-instance-interruptions",
      "parameters": {"durationBeforeInterruption": "PT2M"},
      "targets": {"SpotInstances": "spot"}
    }
  },
  "tags": {"Name": "todo-spot-interrupt", "Project": "aws-lab"}
}
EOF
TPL=$(aws fis create-experiment-template --cli-input-json file://fis-template.json --query experimentTemplate.id --output text); echo $TPL
```

```
EXT3xwjQxX8ao6PSx
```

Viết `${ACC}` có ngoặc nhọn, không viết `$ACC:role`: trong zsh, `:r` sau tên biến là một phép biến đổi chuỗi. Lần đầu tôi viết thiếu ngoặc
 và FIS báo `Cross-account pass role is not allowed`, vì ARN của role bị cắt mất một đoạn.

| Trường | Nghĩa là gì | Giá trị trong lab |
|---|---|---|
| `roleArn` | Role FIS dùng để tác động lên tài nguyên | `fis-spot-lab` |
| `stopConditions` | Dừng thí nghiệm khi một CloudWatch alarm chuyển sang trạng thái báo động (Bài 47). Production luôn nên có | `none` |
| `targets` | Chọn tài nguyên: theo ARN, theo tag, hoặc ngẫu nhiên một phần | ARN máy `todo-spot` |
| `durationBeforeInterruption` | Thời gian báo trước, tối thiểu 2 phút (`PT2M`) | `PT2M` |

Chạy thí nghiệm, rồi cứ khoảng 12 giây đọc trạng thái máy và metadata trong máy:

<details markdown="1">
<summary>Script theo dõi</summary>

```bash
EXP=$(aws fis start-experiment --experiment-template-id $TPL \
  --tags Name=todo-spot-interrupt,Project=aws-lab --query experiment.id --output text)
echo "$EXP $(date +%T)"
for n in $(seq 1 30); do
  ST=$(aws ec2 describe-instances --instance-ids $IS --query "Reservations[0].Instances[0].State.Name" --output text)
  echo "--- $(date +%T) state=$ST"
  if [ "$ST" = running ]; then
    I=$IS ssm_run 'T=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")' \
      'echo "instance-action: $(curl -s -w " [HTTP %{http_code}]" -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/spot/instance-action)"' \
      'echo "rebalance: $(curl -s -w " [HTTP %{http_code}]" -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/events/recommendations/rebalance)"'
  fi
  [ "$ST" = terminated ] && break
  sleep 10
done
aws fis get-experiment --id $EXP --query "experiment.{State:state.status,Reason:state.reason,Start:startTime,End:endTime,Action:actions.interrupt.state.status}"
aws ec2 describe-instances --instance-ids $IS --query "Reservations[0].Instances[0].{State:State.Name,Reason:StateReason.Message}"
aws ec2 describe-spot-instance-requests --spot-instance-request-ids $SIR --query "SpotInstanceRequests[0].{State:State,Status:Status.Code,Message:Status.Message}"
```
</details>

Kết quả (bỏ bớt các vòng lặp giống nhau; khi chưa có thông báo, metadata trả về trang lỗi HTML kèm mã 404, ở đây chỉ giữ mã):

```
EXPL3Xz2ZLtEhSwHgn 00:45:23
--- 00:45:25 state=running
instance-action:  [HTTP 404]
rebalance:  [HTTP 404]
--- 00:45:37 state=running
instance-action:  [HTTP 404]
rebalance:  [HTTP 404]
--- 00:45:49 state=running
instance-action: {"action":"terminate","time":"2026-12-08T17:47:45Z"} [HTTP 200]
rebalance: {"noticeTime":"2026-12-08T17:45:46Z"} [HTTP 200]
...
--- 00:47:40 state=running
instance-action: {"action":"terminate","time":"2026-12-08T17:47:45Z"} [HTTP 200]
rebalance: {"noticeTime":"2026-12-08T17:45:46Z"} [HTTP 200]
--- 00:47:51 state=shutting-down
--- 00:48:01 state=shutting-down
--- 00:48:12 state=terminated
```

```json
{
    "State": "completed",
    "Reason": "Experiment completed.",
    "Start": "2026-12-09T00:45:23.903000+07:00",
    "End": "2026-12-09T00:45:45.243000+07:00",
    "Action": "completed"
}
{
    "State": "terminated",
    "Reason": "Client.UserInitiatedShutdown: User initiated shutdown"
}
{
    "State": "closed",
    "Status": "instance-terminated-by-experiment",
    "Message": "Your Spot instance was terminated by a user-initiated experiment in FIS."
}
```

Dòng thời gian (giờ UTC, máy ghi `Z`; giờ Việt Nam cộng 7):

| Lúc | Chuyện gì xảy ra |
|---|---|
| 17:45:23 | FIS bắt đầu thí nghiệm |
| 17:45:46 | Có **rebalance recommendation** và **instance-action**: `{"action":"terminate","time":"...17:47:45Z"}`. Trường `time` là lúc máy sẽ bị thu hồi, đúng 2 phút sau |
| 17:45:46 → 17:47:45 | Máy vẫn chạy bình thường. Đây là 2 phút để app dọn dẹp |
| khoảng 17:47:45 | Máy chuyển `shutting-down` (lần đọc ở 17:47:51) |
| 17:48:12 | `terminated`. Yêu cầu Spot `closed` |

Vì là thí nghiệm, lý do terminate máy được ghi là *User initiated*, và trạng thái yêu cầu ghi rõ `instance-terminated-by-experiment`. Lần thu hồi thật, trạng thái sẽ là các mã như `instance-terminated-no-capacity`.

Màn hình **EC2 → Spot Requests** sau khi máy bị thu hồi:

![Danh sách Spot Requests (1): sir-k1tgie3k, Request type instance, Instance type t4g.micro, State closed, Capacity i-0615460..., Status instance-t... (cắt), Persistence one-time; bên dưới là Spot savings summary: Total Spot Instances 1, Total Spot cost 0,00 USD, You saved 57%, Total usage 2 vCPU hours và 1 Memory (GiB) hours, Average cost 0,0023 USD mỗi vCPU giờ và 0,0046 USD mỗi Memory giờ]({{ site.baseurl }}/assets/images/post_238/console-05-spot-requests.jpg)

**You saved 57%**: khớp với tính toán ở mục 1.1 cho `t4g.micro`.

##### 2.5. Thiết kế để chịu được thu hồi

Thông báo 2 phút chỉ có ích nếu app biết lắng nghe. Hai cách nhận:

- **Trong máy**: một tiến trình đọc `spot/instance-action` mỗi 5 giây (như script trên), thấy có nội dung thì ra lệnh cho app dừng gọn.
- **Ngoài máy**: EventBridge (Bài 45) nhận sự kiện *EC2 Spot Instance Interruption Warning* và *EC2 Instance Rebalance Recommendation*, gọi Lambda để rút máy khỏi load balancer, gửi thông báo...

Và vài nguyên tắc:

| Nguyên tắc | Vì sao |
|---|---|
| App **không giữ trạng thái** trên máy (dữ liệu ở database, S3, EFS; việc dang dở ở hàng đợi SQS) | Máy biến mất bất cứ lúc nào |
| **Đa dạng** loại máy và AZ (ví dụ `m7g.large`, `m6g.large`, `c7g.xlarge` ở cả 3 AZ) | Mỗi loại máy ở mỗi AZ là một "bể" Spot riêng; một bể cạn thì bể khác vẫn còn |
| Dùng **Auto Scaling Group** với chiến lược phân bổ `price-capacity-optimized` (Bài 18–19) | ASG chọn bể ít bị thu hồi mà giá vẫn thấp, và tự thay máy bị thu hồi |
| Không dùng Spot cho: database chính, máy đơn lẻ giữ dữ liệu, việc không thể làm lại | Thu hồi là mất |

Máy `todo-api` của Bài 14 (một máy, dữ liệu trên EBS) **không hợp** với Spot. Một nhóm máy chạy cùng API, dữ liệu ở RDS, đứng sau load balancer thì hợp.

Đề thi cũ có nhắc **Spot Block** (Spot chạy chắc chắn 1–6 giờ). AWS đã ngừng tính năng này. **Spot Fleet** (gom nhiều yêu cầu Spot và On-Demand) vẫn còn, nhưng với việc mới AWS khuyên dùng Auto Scaling Group hoặc **EC2 Fleet**.

#### 3. Elastic IP: IP public không đổi

Bài 12 (mục 5.5) cho thấy stop rồi start lại là máy nhận IP public mới. Elastic IP là một IPv4 public bạn **giữ trong tài khoản**: gắn vào máy nào thì máy đó dùng IP này, cho tới khi bạn tháo hoặc trả lại.

##### 3.1. Trên console

**EC2 → Network & Security → Elastic IPs → Allocate Elastic IP address**:

![Form Allocate Elastic IP address: Public IPv4 address pool chọn Amazon's pool of IPv4 addresses; ba lựa chọn bị khoá (IPv4 tự mang tới qua BYOIP, pool của Outpost, IPAM pool); Network border group ap-southeast-1; phần Global static IP addresses giới thiệu AWS Global Accelerator với nút Create accelerator]({{ site.baseurl }}/assets/images/post_238/console-03-allocate-eip.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Public IPv4 address pool** | Lấy IP từ đâu. *Amazon's pool*: AWS cấp một IP bất kỳ | Amazon's pool | **BYOIP** khi công ty đã có dải IP riêng, đối tác đã whitelist |
| **Network border group** | Nơi IP được quảng bá. Với region thường là tên region | `ap-southeast-1` | Local Zones, Wavelength Zones |
| **Global static IP addresses** | Gợi ý **Global Accelerator**: hai IP anycast dùng chung toàn cầu, trỏ về nhiều region | | Ứng dụng toàn cầu cần IP cố định và failover giữa region |

Sau khi tạo: chọn IP → **Actions → Associate Elastic IP address** → chọn máy (hoặc network interface).

##### 3.2. Bằng CLI: gắn, stop và start lại máy, tháo, trả

```bash
I=$(aws ec2 describe-instances --filters Name=tag:Name,Values=todo-api Name=instance-state-name,Values=running \
  --query "Reservations[0].Instances[0].InstanceId" --output text)
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].[PublicIpAddress,PrivateIpAddress]" --output text
EIP_ALLOC=$(aws ec2 allocate-address --domain vpc \
  --tag-specifications 'ResourceType=elastic-ip,Tags=[{Key=Name,Value=todo-api-eip},{Key=Project,Value=aws-lab}]' \
  --query AllocationId --output text)
aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query "Addresses[0].{AllocationId:AllocationId,PublicIp:PublicIp,Pool:PublicIpv4Pool,BorderGroup:NetworkBorderGroup}"
```

```
13.229.x.x	10.0.0.158
```

```json
{
    "AllocationId": "eipalloc-08cca02ea7b7dcb3a",
    "PublicIp": "54.169.x.x",
    "Pool": "amazon",
    "BorderGroup": "ap-southeast-1"
}
```

(IP public trong bài được che bớt hai số cuối.) Gắn vào `todo-api`, rồi stop và start lại máy:

```bash
aws ec2 associate-address --allocation-id $EIP_ALLOC --instance-id $I --query AssociationId --output text
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].[PublicIpAddress,PrivateIpAddress]" --output text
aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query "Addresses[0].{PublicIp:PublicIp,InstanceId:InstanceId,PrivateIp:PrivateIpAddress,Eni:NetworkInterfaceId,AssociationId:AssociationId}"
EIP=$(aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query "Addresses[0].PublicIp" --output text)
curl -s http://$EIP:8000/api/info; echo

date +%T; aws ec2 stop-instances --instance-ids $I --query "StoppingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-stopped --instance-ids $I; date +%T
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].[State.Name,PublicIpAddress]" --output text
aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query "Addresses[0].[PublicIp,InstanceId]" --output text
aws ec2 start-instances --instance-ids $I --query "StartingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-running --instance-ids $I; date +%T
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].[State.Name,PublicIpAddress]" --output text
until curl -s -m 3 http://$EIP:8000/health >/dev/null; do sleep 3; done; date +%T
curl -s http://$EIP:8000/api/todos; echo
```

```
eipassoc-0e5deff587eec0c47
54.169.x.x	10.0.0.158
```

```json
{
    "PublicIp": "54.169.x.x",
    "InstanceId": "i-0030f5146dd4f458d",
    "PrivateIp": "10.0.0.158",
    "Eni": "eni-093e8ca561a361df6",
    "AssociationId": "eipassoc-0e5deff587eec0c47"
}
```

```
{"version": "v3", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}
00:47:33
stopping
00:48:04
stopped	54.169.x.x
54.169.x.x	i-0030f5146dd4f458d
pending
00:48:22
running	54.169.x.x
00:48:23
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}, {"id": 3, "title": "Dữ liệu trên ổ EBS riêng", "created_at": 1796749883}]
```

- Gắn EIP xong, IP public tự cấp `13.229.x.x` **biến mất**, thay bằng EIP. Một network interface chỉ có một IP public chính.
- Khi máy **stopped**, EIP **vẫn gắn** với máy. Start lại, IP vẫn là `54.169.x.x`, API trả lời ngay một giây sau khi `running`, đủ ba todo trên ổ `todo-data` (Bài 14).
- EIP thật ra gắn vào **network interface** (`Eni`) và **IP private** (`10.0.0.158`), không gắn trực tiếp vào máy.

Tháo EIP ra, xem máy nhận gì, xem giá, rồi trả EIP:

```bash
ASSOC=$(aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query "Addresses[0].AssociationId" --output text)
aws ec2 disassociate-address --association-id $ASSOC && echo disassociated
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].PublicIpAddress" --output text
aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query "Addresses[0].{PublicIp:PublicIp,InstanceId:InstanceId,AssociationId:AssociationId}"
aws pricing get-products --region us-east-1 --service-code AmazonVPC \
  --filters Type=TERM_MATCH,Field=regionCode,Value=ap-southeast-1 Type=TERM_MATCH,Field=group,Value=VPCPublicIPv4Address \
  --query PriceList --output json | python3 -c '
import json,sys
for s in json.load(sys.stdin):
    d=json.loads(s); a=d["product"]["attributes"]
    p=list(list(d["terms"]["OnDemand"].values())[0]["priceDimensions"].values())[0]
    print(a["usagetype"], p["pricePerUnit"]["USD"], p["description"])'
aws ec2 release-address --allocation-id $EIP_ALLOC && echo released
```

```
disassociated
54.254.x.x
```

```json
{
    "PublicIp": "54.169.x.x",
    "InstanceId": null,
    "AssociationId": null
}
```

```
APS1-PublicIPv4:IdleAddress 0.0050000000 $0.005 per Idle public IPv4 address per hour
APS1-PublicIPv4:InUseAddress 0.0050000000 $0.005 per In-use public IPv4 address per hour
released
```

- Tháo EIP ra, máy (trong subnet có *auto-assign public IP*) nhận một IP tự cấp **mới**, `54.254.x.x`, không phải `13.229.x.x` cũ.
- EIP không gắn vào đâu (`InstanceId: null`) **vẫn tính tiền**: 0,005 USD/giờ, bằng đúng IP đang dùng. Từ năm 2024, mọi IPv4 public đều tính tiền, gắn hay không. EIP để không là tiền mất không: ~3,65 USD/tháng.
- `release-address` trả IP về cho AWS. Đừng trông vào việc lấy lại đúng IP đó: nó có thể đã được cấp cho người khác.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--domain vpc` | EIP dùng trong VPC (kiểu EC2-Classic đã bỏ) | `vpc` | |
| `associate-address --instance-id` | Gắn vào network interface chính của máy | `todo-api` | `--network-interface-id` + `--private-ip-address` cho máy nhiều interface / nhiều IP |
| `--allow-reassociation` | Cho phép "giật" EIP từ máy khác sang | Không | Kịch bản failover thủ công |
| `disassociate-address` | Tháo, EIP vẫn thuộc tài khoản (vẫn tính tiền) | | |
| `release-address` | Trả EIP | Cuối lab | |

Mặc định mỗi region được **5 EIP** (xin tăng được). Khi nào dùng EIP?

| Tình huống | Dùng gì |
|---|---|
| Một máy đơn cần IP cố định để trỏ DNS, hoặc đối tác whitelist IP | **EIP** |
| Nhiều máy phục vụ web | **Load balancer** + DNS (Bài 16), không cần EIP cho từng máy |
| Máy trong subnet private cần IP cố định **khi gọi ra ngoài** (đối tác whitelist) | **NAT Gateway** với EIP (Bài 9): mọi máy ra ngoài cùng một IP |
| IP cố định toàn cầu, failover giữa region | **Global Accelerator** |
| Muốn tránh tiền IPv4 | IPv6, hoặc không gắn IP public, vào máy bằng Session Manager (Bài 13) |

#### 4. Placement group: đặt máy gần hay xa nhau

Bình thường AWS tự chọn máy chủ vật lý cho máy của bạn. Placement group cho phép bạn nói "để chúng sát nhau" hoặc "để chúng xa nhau".

![Ba kiểu placement group trong một AZ. Cluster: các máy dồn vào cùng một khu (cùng rack hoặc rack sát nhau), mạng giữa các máy nhanh nhất, nhưng sự cố ở khu đó ảnh hưởng tất cả. Spread: mỗi máy một rack riêng (rack có nguồn điện và mạng riêng), tối đa 7 máy mỗi AZ, một rack hỏng chỉ mất một máy. Partition: các máy chia vào các phân vùng (partition 1, 2, 3), mỗi phân vùng là một nhóm rack riêng, nhiều máy trong một phân vùng, một rack hỏng chỉ ảnh hưởng một phân vùng; dùng cho Kafka, Cassandra, HDFS. Spread và partition trải được qua nhiều AZ; cluster chỉ trong một AZ]({{ site.baseurl }}/assets/images/post_238/placement-groups.svg)

##### 4.1. Trên console

**EC2 → Network & Security → Placement Groups → Create placement group**:

![Form Create placement group: ô Name; Placement strategy có năm lựa chọn: Cluster (gom các máy sát nhau trong một AZ để mạng giữa các máy có độ trễ thấp, băng thông cao), Spread (đang chọn, đặt một nhóm nhỏ máy trên phần cứng khác nhau để giảm sự cố cùng lúc), Partition (chia máy vào các phân vùng logic, các nhóm ở phân vùng khác nhau không chung phần cứng), Precision Time (đặt máy trên phần cứng có nguồn thời gian chính xác cao), Specify a custom strategy; Spread level Rack (No restrictions)]({{ site.baseurl }}/assets/images/post_238/console-04-placement-group.jpg)

| Chiến lược | Làm gì | Giới hạn | Dùng khi |
|---|---|---|---|
| **Cluster** | Gom máy sát nhau **trong một AZ** | Một AZ. Chỉ một số loại máy (không có họ `t`). Nên tạo tất cả máy cùng lúc, cùng loại, kẻo thiếu chỗ | HPC, mô hình máy học phân tán, ứng dụng cần độ trễ mạng giữa các máy cực thấp |
| **Spread** | Mỗi máy một **rack riêng** (nguồn điện, mạng riêng) | **Tối đa 7 máy mỗi AZ** mỗi group | Vài máy quan trọng không được hỏng cùng lúc, như các node của một cụm nhỏ |
| **Partition** | Chia máy thành **phân vùng**, mỗi phân vùng một nhóm rack riêng | Tối đa 7 phân vùng mỗi AZ, mỗi phân vùng nhiều máy | Hệ phân tán lớn tự nhân bản dữ liệu: **Kafka, Cassandra, HDFS, HBase**. Máy biết mình ở phân vùng nào qua metadata |
| Precision Time, custom | Mới: phần cứng có đồng hồ chính xác; chiến lược tuỳ chỉnh | | Đề SAA-C03 chưa hỏi |

Placement group **miễn phí**.

##### 4.2. Bằng CLI

```bash
aws ec2 create-placement-group --group-name todo-cluster --strategy cluster \
  --tag-specifications 'ResourceType=placement-group,Tags=[{Key=Project,Value=aws-lab}]' --query "PlacementGroup.[GroupName,Strategy,State]" --output text
aws ec2 create-placement-group --group-name todo-spread --strategy spread --spread-level rack \
  --tag-specifications 'ResourceType=placement-group,Tags=[{Key=Project,Value=aws-lab}]' --query "PlacementGroup.[GroupName,Strategy,SpreadLevel,State]" --output text
aws ec2 create-placement-group --group-name todo-partition --strategy partition --partition-count 3 \
  --tag-specifications 'ResourceType=placement-group,Tags=[{Key=Project,Value=aws-lab}]' --query "PlacementGroup.[GroupName,Strategy,PartitionCount,State]" --output text
aws ec2 describe-placement-groups --group-names todo-cluster todo-spread todo-partition \
  --query "PlacementGroups[].[GroupName,Strategy,SpreadLevel,PartitionCount,State]" --output table
```

```
todo-cluster	cluster	available
todo-spread	spread	rack	available
todo-partition	partition	3	available
--------------------------------------------------------------
|                   DescribePlacementGroups                  |
+-----------------+------------+-------+-------+-------------+
|  todo-cluster   |  cluster   |  None |  None |  available  |
|  todo-spread    |  spread    |  rack |  None |  available  |
|  todo-partition |  partition |  rack |  3    |  available  |
+-----------------+------------+-------+-------+-------------+
```

Thử đặt `t4g.micro` vào cluster:

```bash
aws ec2 run-instances --image-id $AMI --instance-type t4g.micro --subnet-id $PUB_A --security-group-ids $SG \
  --placement GroupName=todo-cluster --query "Instances[0].InstanceId" --output text
```

```
aws: [ERROR]: An error occurred (InvalidParameterCombination) when calling the RunInstances operation: Cluster placement groups are not supported by the 't4g.micro' instance type. Specify a supported instance type or change the placement group strategy, and try again.
```

Họ `t` không vào được cluster. Spread thì được, hai máy một lần:

```bash
aws ec2 run-instances --image-id $AMI --instance-type t4g.micro --count 2 --subnet-id $PUB_A --security-group-ids $SG \
  --placement GroupName=todo-spread --metadata-options HttpTokens=required \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=todo-spread},{Key=Project,Value=aws-lab}]' \
  --query "Instances[].[InstanceId,Placement.AvailabilityZone]" --output text
aws ec2 describe-instances --filters Name=placement-group-name,Values=todo-spread Name=instance-state-name,Values=pending,running \
  --query "Reservations[].Instances[].[InstanceId,Placement.GroupName,Placement.AvailabilityZone,State.Name]" --output text
```

```
i-07e4d2f2e9f8e09de	ap-southeast-1a
i-06c2a987e95d8ebfe	ap-southeast-1a
i-06c2a987e95d8ebfe	todo-spread	ap-southeast-1a	running
i-07e4d2f2e9f8e09de	todo-spread	ap-southeast-1a	running
```

AWS không cho xem rack nào; bạn chỉ biết máy thuộc group nào (và với partition, phân vùng số mấy). Hai máy trong cùng AZ nhưng chắc chắn ở hai rack khác nhau.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--strategy` | `cluster`, `spread`, `partition` | Cả ba | |
| `--spread-level` | `rack` (mặc định) hoặc `host` (chỉ trên Outposts) | `rack` | |
| `--partition-count` | Số phân vùng, tối đa 7 | 3 | Bằng số bản sao dữ liệu của hệ phân tán |
| `--placement GroupName=...` | Đặt máy vào group (lúc tạo máy) | `todo-spread` | Thêm `PartitionNumber=N` để chọn phân vùng |

Máy đang chạy **không chuyển vào group được**: phải stop máy, chạy `aws ec2 modify-instance-placement --group-name ...`, rồi start lại. Group đang có máy thì không xoá được:

```bash
for G in todo-cluster todo-spread todo-partition; do aws ec2 delete-placement-group --group-name $G && echo "deleted $G"; done
```

```
deleted todo-cluster
aws: [ERROR]: An error occurred (InvalidPlacementGroup.InUse) when calling the DeletePlacementGroup operation: The placement group 'todo-spread' is in use and may not be deleted.
deleted todo-partition
```

Terminate hai máy trước, rồi xoá:

```bash
aws ec2 terminate-instances --instance-ids i-06c2a987e95d8ebfe i-07e4d2f2e9f8e09de --query "TerminatingInstances[].CurrentState.Name" --output text
aws ec2 wait instance-terminated --instance-ids i-06c2a987e95d8ebfe i-07e4d2f2e9f8e09de
aws ec2 delete-placement-group --group-name todo-spread && echo "deleted todo-spread"
```

```
shutting-down	shutting-down
deleted todo-spread
```

#### 5. Làm bằng Terraform

Stack `infra/spot-eip`: một placement group kiểu spread, một máy **Spot** trong group đó, và một **Elastic IP** gắn vào máy. `versions.tf`, `providers.tf`, `variables.tf` giống Bài 14.

`data.tf`:

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnet" "public_a" {
  vpc_id = data.aws_vpc.main.id
  tags   = { Name = "todo-public-a" }
}

data "aws_security_group" "api" {
  vpc_id = data.aws_vpc.main.id
  name   = "todo-api-sg"
}

data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}
```

`main.tf`:

```hcl
# Spread: mỗi máy trên một rack riêng (tối đa 7 máy mỗi AZ)
resource "aws_placement_group" "spread" {
  name         = "todo-spread-tf"
  strategy     = "spread"
  spread_level = "rack"
}

resource "aws_instance" "worker" {
  ami                    = data.aws_ssm_parameter.al2023_arm.value
  instance_type          = "t4g.micro"
  subnet_id              = data.aws_subnet.public_a.id
  vpc_security_group_ids = [data.aws_security_group.api.id]
  iam_instance_profile   = "todo-api-ec2"
  placement_group        = aws_placement_group.spread.id

  # Chạy bằng Spot thay vì On-Demand
  instance_market_options {
    market_type = "spot"
    spot_options {
      spot_instance_type             = "one-time"
      instance_interruption_behavior = "terminate"
      # Không đặt max_price: mặc định trần là giá On-Demand
    }
  }

  metadata_options {
    http_tokens = "required"
  }

  tags = { Name = "todo-worker-spot-tf" }
}

# IP public cố định, giữ nguyên dù máy stop/start hay bị thay
resource "aws_eip" "worker" {
  domain = "vpc"
  tags   = { Name = "todo-worker-eip-tf" }
}

resource "aws_eip_association" "worker" {
  allocation_id = aws_eip.worker.id
  instance_id   = aws_instance.worker.id
}
```

`outputs.tf`:

```hcl
output "instance_id" { value = aws_instance.worker.id }
output "lifecycle" { value = aws_instance.worker.instance_lifecycle }
output "spot_request_id" { value = aws_instance.worker.spot_instance_request_id }
output "eip" { value = aws_eip.worker.public_ip }
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `instance_market_options` | Biến máy thành Spot. Bỏ khối này là On-Demand | `spot`, `one-time`, `terminate` | |
| `max_price` (không đặt) | Trần giá | Mặc định = On-Demand | |
| `placement_group` | Đặt máy vào group | `todo-spread-tf` | |
| `aws_eip` + `aws_eip_association` | EIP và việc gắn là **hai tài nguyên riêng**. Máy bị thay (đổi AMI, đổi user data), Terraform tạo máy mới và gắn **lại cùng EIP** | | Cũng có thể đặt `instance` ngay trong `aws_eip`, nhưng tách ra rõ ràng hơn |

Máy Spot một lần chạy bằng Terraform phù hợp để thử nghiệm. Chạy Spot thật sự trong production, dùng **launch template + Auto Scaling Group** (Bài 18), vì ASG tự thay máy bị thu hồi; một `aws_instance` bị thu hồi thì chỉ biến mất, lần `plan` sau Terraform mới đòi tạo lại.

```bash
cd infra/spot-eip
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Output của <code>plan</code> (phần Spot) và <code>apply</code></summary>

```
  # aws_eip.worker will be created
  # aws_eip_association.worker will be created
  # aws_instance.worker will be created
      + instance_market_options {
          + market_type = "spot"
              + instance_interruption_behavior = "terminate"
              + spot_instance_type             = "one-time"
  # aws_placement_group.spread will be created
Plan: 4 to add, 0 to change, 0 to destroy.
...
aws_placement_group.spread: Creation complete after 1s [id=todo-spread-tf]
aws_eip.worker: Creation complete after 1s [id=eipalloc-0a510ede9e07e84db]
aws_instance.worker: Creation complete after 13s [id=i-0d1bdcb6259d598c8]
aws_eip_association.worker: Creation complete after 2s [id=eipassoc-06463fdf0a4aab51d]

Apply complete! Resources: 4 added, 0 changed, 0 destroyed.

Outputs:

eip = "18.142.x.x"
instance_id = "i-0d1bdcb6259d598c8"
lifecycle = "spot"
spot_request_id = "sir-n6bi3jqj"
```
</details>

Kiểm tra bằng CLI và xem có lệch (drift) không:

```bash
I=$(terraform output -raw instance_id)
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].{Lifecycle:InstanceLifecycle,Group:Placement.GroupName,AZ:Placement.AvailabilityZone,PublicIp:PublicIpAddress,State:State.Name}"
aws ec2 describe-addresses --filters Name=tag:Name,Values=todo-worker-eip-tf --query "Addresses[0].[PublicIp,InstanceId]" --output text
terraform plan -detailed-exitcode > /dev/null; echo "exit=$?"
```

```json
{
    "Lifecycle": "spot",
    "Group": "todo-spread-tf",
    "AZ": "ap-southeast-1a",
    "PublicIp": "18.142.x.x",
    "State": "running"
}
```

```
18.142.x.x	i-0d1bdcb6259d598c8
exit=0
```

Máy là Spot, nằm trong `todo-spread-tf`, IP public chính là EIP. `exit=0`: hạ tầng khớp code.

```bash
terraform destroy
```

```
aws_eip_association.worker: Destruction complete after 1s
aws_eip.worker: Destruction complete after 1s
aws_instance.worker: Destruction complete after 30s
aws_placement_group.spread: Destruction complete after 0s
Destroy complete! Resources: 4 destroyed.
```

Terraform tự xoá theo đúng thứ tự: tháo EIP, trả EIP, terminate máy, rồi mới xoá placement group (group còn máy thì không xoá được, như mục 4.2).

#### 6. Kiểm tra: tiền và IP có đúng như mong đợi

##### 6.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Máy nào là Spot | `aws ec2 describe-instances --query "Reservations[].Instances[].[InstanceId,InstanceLifecycle]"` | Máy Spot có `spot`; máy On-Demand là `None` |
| Spot dùng giá trần mặc định | `aws ec2 describe-spot-instance-requests --query "SpotInstanceRequests[].[SpotInstanceRequestId,SpotPrice]"` | Bằng giá On-Demand của loại máy |
| Không có EIP để không | `aws ec2 describe-addresses --query "Addresses[?AssociationId==null].[PublicIp,AllocationId]"` | Rỗng. Mỗi dòng là 3,65 USD/tháng |
| Máy trong đúng placement group | `aws ec2 describe-instances --filters Name=placement-group-name,Values=<tên>` | Đủ các máy mong muốn |

##### 6.2. Hỏi AWS

| Kiểm tra | Lệnh / nơi xem | Kết quả đúng |
|---|---|---|
| Yêu cầu Spot đã có máy | `describe-spot-instance-requests` | `State: active`, `Status: fulfilled` |
| Lý do máy Spot biến mất | `describe-spot-instance-requests`, trường `Status.Code` | Ví dụ `instance-terminated-no-capacity` (thu hồi thật), `instance-terminated-by-experiment` (FIS) |
| Savings Plans dùng có hết cam kết không | **Billing → Savings Plans → Utilization report** | Gần 100%. Thấp là đang trả cho cam kết không dùng |
| Phần nào còn trả On-Demand | **Savings Plans → Coverage report**, **Recommendations** | Coverage cao cho phần nền; Recommendations gợi ý mức cam kết dựa trên 7, 30, 60 ngày dùng |
| Tiết kiệm từ Spot | **EC2 → Spot Requests → Savings summary** | Như ảnh ở mục 2.4 |

##### 6.3. Thử thật

| Thử | Cách | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| App chịu được thu hồi Spot | FIS, mục 2.4 | App thấy `instance-action`, dừng gọn trong 2 phút; ASG tạo máy thay | Không ai đọc metadata / không có rule EventBridge |
| EIP giữ nguyên sau khi stop rồi start lại máy | Mục 3.2 | IP không đổi, DNS vẫn trỏ đúng | Máy có nhiều interface, EIP gắn nhầm interface |
| Placement group đúng loại máy | Tạo máy trong group | Thành công | `InvalidParameterCombination` (loại máy không hỗ trợ), `InsufficientInstanceCapacity` (cluster hết chỗ: thử lại sau, hoặc tạo tất cả máy một lần) |

#### Dọn tài nguyên

Đây là bài cuối của phần EC2: dọn **toàn bộ** những gì Bài 12–15 tạo ra, chỉ giữ stack `network` (VPC, subnet) cho các bài sau.

Các mục trên đã terminate máy Spot, trả EIP, xoá placement group, destroy stack Terraform. Còn lại FIS, máy `todo-api` và những thứ đi kèm:

```bash
# FIS
aws fis delete-experiment-template --id $TPL --query experimentTemplate.id --output text
aws iam detach-role-policy --role-name fis-spot-lab --policy-arn arn:aws:iam::aws:policy/service-role/AWSFaultInjectionSimulatorEC2Access
aws iam delete-role --role-name fis-spot-lab && echo "deleted role fis-spot-lab"
# Máy todo-api, rồi ổ dữ liệu (DeleteOnTermination=false nên còn lại)
aws ec2 terminate-instances --instance-ids $I --query "TerminatingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-terminated --instance-ids $I
aws ec2 describe-volumes --query "Volumes[].[VolumeId,State,Tags[?Key=='Name']|[0].Value]" --output text
aws ec2 delete-volume --volume-id vol-062cc90e5cf739317 && echo "deleted vol-062cc90e5cf739317"
# Role của máy (Bài 13)
aws iam remove-role-from-instance-profile --instance-profile-name todo-api-ec2 --role-name todo-api-ec2
aws iam delete-instance-profile --instance-profile-name todo-api-ec2
aws iam detach-role-policy --role-name todo-api-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam delete-role --role-name todo-api-ec2 && echo "deleted role todo-api-ec2"
# Security Group (Bài 12, 13) và key pair (Bài 12)
aws ec2 delete-security-group --group-id $SG --query Return --output text
aws ec2 delete-security-group --group-id $(aws ec2 describe-security-groups --filters Name=group-name,Values=todo-ec2-sg --query "SecurityGroups[0].GroupId" --output text) --query Return --output text
aws ec2 delete-key-pair --key-name todo-key --query Return --output text
```

```
EXT3xwjQxX8ao6PSx
deleted role fis-spot-lab
shutting-down
vol-062cc90e5cf739317	available	todo-data
deleted vol-062cc90e5cf739317
deleted role todo-api-ec2
True
True
True
```

Sau khi terminate máy, chỉ còn **ổ `todo-data`** ở trạng thái `available`: ổ gốc đã tự xoá theo máy, ổ dữ liệu thì không (Bài 14, mục 4.1). Nếu quên bước này, ổ nằm đó tính tiền mãi.

Kiểm tra lần cuối cho phần EC2:

```bash
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query "length(Reservations)"
aws ec2 describe-volumes --query "length(Volumes)"
aws ec2 describe-snapshots --owner-ids self --query "length(Snapshots)"
aws ec2 describe-images --owners self --query "length(Images)"
aws ec2 describe-addresses --query "length(Addresses)"
aws ec2 describe-placement-groups --query "length(PlacementGroups)"
aws ec2 describe-key-pairs --query "length(KeyPairs)"
aws ec2 describe-spot-instance-requests --filters Name=state,Values=open,active --query "length(SpotInstanceRequests)"
aws efs describe-file-systems --query "length(FileSystems)"
```

```
0
0
0
0
0
0
0
0
0
```

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| Máy Spot, hai máy spread, stack `infra/spot-eip` | Đã xoá | |
| Elastic IP | Đã trả | **Có**, 0,005 USD/giờ kể cả khi không gắn |
| Placement group, Spot request, FIS template và role | Đã xoá | Không |
| Máy `todo-api`, ổ `todo-data`, role `todo-api-ec2`, SG, key pair | Đã xoá | Máy và ổ: có |
| Stack `network` | **Giữ** cho các bài sau | Không (không có NAT Gateway) |

#### Tóm tắt

- Cùng một máy `m7g.large`: On-Demand 0,102 USD/giờ; Savings Plans 1 năm 0,0675–0,076 (rẻ hơn 25–34%), 3 năm tới 55%; RI 3 năm trả trước hết 61%; Spot khoảng 40% (với `t4g.micro` gần 60%).
- **Savings Plans** cam kết USD/giờ, **Compute** linh hoạt nhất (mọi họ máy, region, cả Fargate và Lambda), **EC2 Instance** rẻ hơn nhưng khoá họ máy và region. Giá bằng đúng Convertible RI và Standard RI tương ứng. Không cái nào **giữ chỗ**; cần giữ chỗ dùng **Capacity Reservation** (hoặc zonal RI).
- **Spot** dùng dung lượng dư, bị thu hồi với thông báo **2 phút** ở `spot/instance-action`, thường kèm **rebalance recommendation** sớm hơn. Hợp với việc không giữ trạng thái, đa dạng loại máy và AZ, chạy trong Auto Scaling Group. Thử bằng **AWS FIS** trước khi tin.
- **Elastic IP** giữ nguyên IP khi stop rồi start lại máy, gắn vào network interface, tính 0,005 USD/giờ **dù gắn hay không**. Nhiều máy thì dùng load balancer, máy private gọi ra ngoài thì dùng NAT Gateway.
- **Placement group**: **cluster** (sát nhau, một AZ, độ trễ thấp, không có họ `t`), **spread** (mỗi máy một rack, tối đa 7 máy mỗi AZ), **partition** (nhóm rack riêng cho Kafka, Cassandra, HDFS).

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Tải ổn định 24/7 trong 1–3 năm, giảm chi phí" | **Savings Plans** hoặc **Reserved Instances** |
| "Linh hoạt đổi họ máy, region, chuyển sang Fargate/Lambda mà vẫn được giảm giá" | **Compute Savings Plans** |
| "Giảm sâu nhất cho một loại máy cố định, trả trước được" | **Standard RI**, 3 năm, **All Upfront** (hoặc EC2 Instance Savings Plan) |
| "Có RI không dùng nữa, muốn lấy lại tiền" | Bán trên **Reserved Instance Marketplace** (chỉ Standard RI) |
| "Phải chắc chắn có máy ở một AZ cho một sự kiện, không cam kết dài hạn" | **On-Demand Capacity Reservation** |
| "Batch, xử lý ảnh, CI, phân tích; chạy lúc nào cũng được, chịu được gián đoạn, rẻ nhất" | **Spot** |
| "Máy Spot cần biết trước khi bị thu hồi" | **Thông báo 2 phút** qua metadata `spot/instance-action` hoặc EventBridge |
| "Giữ dữ liệu trên ổ khi Spot bị thu hồi" | Interruption behavior **stop** hoặc **hibernate** (yêu cầu **persistent**) |
| "Nhóm Spot tự chọn bể ít bị thu hồi" | ASG / EC2 Fleet với **price-capacity-optimized**, đa dạng loại máy, **Capacity Rebalancing** |
| "Bản quyền phần mềm tính theo socket/core" | **Dedicated Host** |
| "Không được chung phần cứng với khách hàng khác" | **Dedicated Instance** (hoặc Dedicated Host) |
| "IP public không đổi sau stop/start" | **Elastic IP** |
| "Tiết kiệm chi phí IPv4" | Trả các EIP không dùng; dùng load balancer, Session Manager, IPv6 |
| "HPC, cần độ trễ mạng thấp nhất giữa các máy" | **Cluster placement group** (kèm loại máy có mạng nhanh, ENA/EFA) |
| "Vài máy quan trọng không được hỏng cùng lúc do phần cứng" | **Spread placement group** (tối đa 7 máy mỗi AZ) |
| "Kafka, Cassandra, HDFS lớn, cần biết máy nào chung phần cứng" | **Partition placement group** |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy 10 máy `m7g.large` 24/7 cho API. Trong năm tới họ dự định chuyển một phần sang `c7g` và một phần sang ECS Fargate. Cách nào giảm chi phí mà không mất mức giảm khi chuyển đổi?

- A. Mua Standard Reserved Instances 3 năm cho `m7g.large`.
- B. Mua Compute Savings Plan 1 năm với cam kết bằng mức dùng nền.
- C. Chuyển toàn bộ sang Spot.
- D. Mua EC2 Instance Savings Plan cho họ `m7g`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Compute Savings Plan áp dụng cho mọi họ máy và cả Fargate. A và D khoá họ `m7g`: chuyển sang `c7g` hay Fargate là mất giảm giá. C: API chạy liên tục, bị thu hồi sẽ gián đoạn dịch vụ.
</details>

**Câu 2.** Một hệ thống xử lý ảnh lấy việc từ hàng đợi SQS. Mỗi việc mất 30 giây, làm lại được nếu bị dừng. Tải thay đổi theo giờ. Cách chạy rẻ nhất mà vẫn đáng tin?

- A. Một máy On-Demand lớn chạy 24/7.
- B. Auto Scaling Group dùng Spot với nhiều loại máy, nhiều AZ, scale theo độ dài hàng đợi.
- C. Reserved Instances cho mức tải cao nhất.
- D. Dedicated Hosts.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Việc ngắn, làm lại được, trạng thái nằm ở SQS: hợp với Spot. Đa dạng loại máy và AZ để giảm khả năng bị thu hồi cùng lúc; ASG tự thay máy. C trả cho mức đỉnh cả lúc rảnh. D đắt và không cần.
</details>

**Câu 3.** Một ứng dụng trên máy Spot cần lưu tiến độ trước khi máy bị thu hồi. Ứng dụng nên dựa vào đâu?

- A. CloudTrail ghi lệnh TerminateInstances.
- B. Metadata `spot/instance-action` (hoặc sự kiện EventBridge *EC2 Spot Instance Interruption Warning*), có trước khoảng 2 phút.
- C. Health check của load balancer.
- D. Không có cách nào; máy Spot dừng ngay lập tức.

<details markdown="1">
<summary>Đáp án</summary>

**B.** AWS báo trước 2 phút; lab thấy `{"action":"terminate","time":...}` xuất hiện đúng 2 phút trước khi máy chuyển `shutting-down`. A, C chỉ biết sau khi chuyện đã xảy ra.
</details>

**Câu 4.** Một ứng dụng mô phỏng khoa học chạy trên 16 máy, trao đổi dữ liệu liên tục giữa các máy, cần độ trễ mạng thấp nhất và băng thông cao nhất. Chọn gì?

- A. Spread placement group trải trên 3 AZ.
- B. Partition placement group với 7 phân vùng.
- C. Cluster placement group trong một AZ, dùng loại máy hỗ trợ mạng nâng cao.
- D. Mỗi máy một Elastic IP.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Cluster gom máy sát nhau trong một AZ cho độ trễ thấp nhất. A, B tối ưu cho chịu lỗi, đặt máy xa nhau. D không liên quan, và traffic giữa các máy nên đi qua IP private.
</details>

**Câu 5.** Sau khi rà soát hoá đơn, đội vận hành thấy khoản "Public IPv4" cao bất thường. Họ có nhiều Elastic IP từ các dự án cũ không còn gắn vào máy nào. Việc nên làm?

- A. Không cần làm gì, EIP không gắn thì miễn phí.
- B. Release các EIP không dùng; với máy cần truy cập quản trị, dùng Session Manager thay vì IP public.
- C. Chuyển EIP sang region khác.
- D. Stop các máy để EIP không tính tiền.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mọi IPv4 public tính 0,005 USD/giờ, gắn hay không (lab: `IdleAddress` và `InUseAddress` cùng giá). A là hiểu biết cũ. C không làm được (EIP thuộc một region). D sai vì EIP gắn vào máy đang stop vẫn tính tiền.
</details>

Hết phần EC2. Đến giờ todo API chỉ chạy trên **một** máy: máy đó hỏng thì API cũng ngừng phục vụ, và mỗi lần thay máy thì IP lại đổi.
 Bài tiếp theo đặt API sau **Application Load Balancer**: một địa chỉ cố định phía trước, nhiều máy phía sau, máy nào hỏng thì ALB tự bỏ qua.
