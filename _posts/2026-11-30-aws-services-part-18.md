---
layout: post
title:  "241. AWS cho backend developer (Bài 9: Elastic IP – địa chỉ IP công khai cố định)."
date:   2026-11-30 05:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 9
---
[Bài trước]({{ site.baseurl }}/aws-services-part-19/) chạy todo API trên EC2 và gọi nó qua IP công khai của máy. IP đó có một đặc điểm làm nhiều người mới bất ngờ: **stop rồi start máy là IP đổi**. Bài này cho bạn tận mắt thấy điều đó, rồi dùng **Elastic IP** để giữ IP cố định, và nói rõ cả hai loại IP tốn tiền ra sao. Cuối bài là phần dọn toàn bộ tài nguyên của bài 6 tới 9.

> **Trong bài này**
> - Bạn sẽ làm được: quan sát IP tự cấp đổi sau stop/start, cấp phát và gắn Elastic IP bằng console trước rồi bằng CLI, kiểm chứng IP và dữ liệu còn nguyên sau stop/start, tìm Elastic IP đang để không, giải phóng nó; dọn sạch VPC, Security Group, máy, role và bucket của cả đợt.
> - Lab: 15 phút với console, thêm 15 phút nếu làm cả cách CLI, cộng 5 phút dọn. Chi phí: máy của bài 8 (khoảng 0,02 USD mỗi giờ) cộng Elastic IP 0,005 USD mỗi giờ, tổng vài cent nếu làm trong một buổi.
> - Đề thi: SAA-C03 D4 (chi phí IPv4 công khai, IP để không), D2 (failover bằng chuyển IP). CLF-C02 D3.

#### Là gì và giải quyết vấn đề gì

Trên VPS, IP tĩnh đi kèm máy và theo máy suốt đời. Trên EC2, IP công khai bạn thấy ở bài 8 là **IP tự cấp** (auto-assigned): AWS lấy một địa chỉ từ kho chung gắn vào máy khi máy chạy, và **thu về khi máy stop**. Start lại, máy nhận một địa chỉ khác. Ai đang gọi theo IP cũ sẽ mất kết nối.

<mark>Elastic IP</mark> (EIP) là một địa chỉ IPv4 công khai **thuộc về tài khoản của bạn**. Bạn gắn nó vào một máy hay một network interface, và nó **giữ nguyên** cho tới khi bạn tự giải phóng, bất kể máy stop, start hay bị thay bằng máy khác.

![So sánh IP tự cấp và Elastic IP khi stop/start: IP tự cấp đổi sau khi start lại, Elastic IP giữ nguyên; cả hai đều tính phí]({{ site.baseurl }}/assets/images/post_241/eip-stop-start.svg)

#### Khái niệm cần nhớ

- **Hai bước tách rời**: **allocate** (cấp phát) lấy một IP về tài khoản; **associate** (gắn) đưa IP đó vào máy hoặc network interface. Ngược lại là **disassociate** (gỡ) rồi **release** (giải phóng, trả về AWS).
- **Gắn EIP thay thế IP tự cấp**: máy chỉ có một IPv4 công khai trên mỗi network interface. Gắn EIP vào thì IP tự cấp cũ bị trả lại AWS ngay, không lấy lại được. Gỡ EIP ra thì máy nhận một IP tự cấp **mới**.
- **Thuộc một Region**: EIP chỉ gắn được vào tài nguyên trong Region nơi nó được cấp phát. Mặc định mỗi Region tối đa 5 EIP, xin tăng qua Service Quotas.
- **IP riêng không đổi**: IP trong VPC (<mark>10.0.0.x</mark>) của máy giữ nguyên qua stop/start; chỉ IP công khai tự cấp đổi.
- **Tên DNS công khai** của máy (<mark>ec2-13-215-...compute.amazonaws.com</mark>) chứa IP trong tên, nên đổi theo IP.
- **Remap**: chuyển EIP từ máy hỏng sang máy dự phòng là cách failover thủ công đơn giản nhất, không cần đổi DNS.
- **Nguồn IP khác**: ngoài kho IP của Amazon, doanh nghiệp có thể mang dải IP của mình lên AWS (BYOIP) hoặc quản lý tập trung bằng IPAM. Form cấp phát trên console có các lựa chọn này nhưng tắt khi bạn không có.

#### Khi nào dùng, khi nào không

| Tình huống | Elastic IP |
|---|---|
| Đối tác bắt buộc whitelist IP của server bạn | Hợp |
| Máy đơn cần IP không đổi sau stop/start | Hợp |
| Web sau <mark>ALB</mark> | Không cần: người dùng gọi tên DNS của ALB qua Route 53 (bài 10, 12) |
| Nhóm Auto Scaling, máy đến và đi liên tục | Không hợp, mỗi máy một EIP không thực tế |
| Máy trong private subnet cần IP **nguồn** cố định khi gọi ra ngoài | Không gắn vào máy; EIP gắn vào **NAT Gateway**, mọi máy đi ra bằng IP đó |
| Chỉ cần một địa chỉ ổn định để gọi | Dùng tên DNS, không dùng IP |

Quy tắc: **ưu tiên tên DNS, chỉ giữ IP cố định khi buộc phải**.

#### Chi phí

Từ 1/2/2024, AWS tính phí **mọi địa chỉ IPv4 công khai**, gồm cả IP tự cấp lẫn Elastic IP, theo giờ cho mỗi địa chỉ: **0,005 USD mỗi giờ** tại thời điểm viết, khoảng 3,6 USD một tháng. Phí áp dụng cả khi IP đang gắn vào máy chạy lẫn khi EIP **để không** (đã cấp phát nhưng không gắn vào đâu, hoặc gắn vào máy đang stop).

Hệ quả thực tế:

- IP tự cấp tự mất khi máy stop, nên không tốn tiền lúc máy dừng. EIP thì tốn tiền **cho tới khi bạn release**.
- Một EIP bị quên sau khi xoá máy là khoản phí nhỏ nhưng chạy mãi. Phần lab có lệnh tìm EIP để không.
- Muốn biết tài khoản đang có bao nhiêu IPv4 công khai và loại gì, dùng **Public IP Insights** trong VPC IPAM (miễn phí); console có đường link tới nó ngay trên trang Elastic IP.

Đơn giá mới nhất ở [trang giá VPC](https://aws.amazon.com/vpc/pricing/), tab Public IPv4 Address. Tài khoản Free plan: khoản này trừ vào credit.

#### Lab: giữ IP cố định cho todo API

Cần máy <mark>todo-ec2</mark> của bài 8 đang chạy, và file <mark>~/aws-lab/ec2/instance.env</mark> do bước chung của bài 8 ghi. Nếu đã terminate máy, chạy lại bước 2 của cách CLI ở bài 8 (role vẫn còn) rồi chạy bước chung để ghi lại <mark>instance.env</mark>.

##### Bước 1 (chung): IP tự cấp đổi sau stop/start

Trên console: **Instances** → chọn <mark>todo-ec2</mark>, ghi lại **Public IPv4 address** → **Instance state** → **Stop instance** → đợi trạng thái <mark>Stopped</mark> (cột Public IPv4 trống) → **Instance state** → **Start instance** → đợi <mark>Running</mark> và so IP mới với IP cũ.

Bằng CLI, cùng việc đó:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/ec2/instance.env
ip() { aws ec2 describe-instances --instance-ids $INSTANCE_ID \
  --query "Reservations[0].Instances[0].[State.Name, PublicIpAddress]" --output text; }
ip
aws ec2 stop-instances --instance-ids $INSTANCE_ID --query "StoppingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-stopped --instance-ids $INSTANCE_ID
ip
aws ec2 start-instances --instance-ids $INSTANCE_ID --query "StartingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-running --instance-ids $INSTANCE_ID
ip
```

```
running	18.140.3.232
stopping
stopped	None
pending
running	13.250.42.246
```

Khi máy dừng, nó không có IP công khai nào (<mark>None</mark>). Chạy lại, nó nhận địa chỉ khác hẳn. App vẫn tự chạy sau khi start vì systemd đã <mark>enable</mark> service ở bài 8, nhưng ai còn giữ IP cũ thì gọi vào khoảng không.

##### Cách 1: Console

**Bước 2: cấp phát Elastic IP.** EC2 console → menu trái **Network & Security** → **Elastic IPs** → **Allocate Elastic IP address**. **Public IPv4 address pool** để <mark>Amazon's pool of IPv4 addresses</mark>, **Network border group** để <mark>ap-southeast-1</mark>.

![Allocate Elastic IP address: Amazon's pool of IPv4 addresses, network border group ap-southeast-1]({{ site.baseurl }}/assets/images/post_241/console-01-allocate.jpg)

Kéo xuống **Tags**, thêm <mark>Name</mark> = <mark>todo-eip</mark> và <mark>Project</mark> = <mark>aws-lab</mark>, bấm **Allocate**.

![Tags của Elastic IP: Name todo-eip, Project aws-lab]({{ site.baseurl }}/assets/images/post_241/console-02-tags.jpg)

Từ giây phút này EIP đã tính tiền, dù chưa gắn vào đâu.

![Elastic IP address allocated successfully, nút Associate this Elastic IP address]({{ site.baseurl }}/assets/images/post_241/console-03-allocated.jpg)

**Bước 3: gắn vào máy.** Bấm **Associate this Elastic IP address** trên thông báo xanh (hoặc chọn EIP → **Actions** → **Associate Elastic IP address**). **Resource type** chọn <mark>Instance</mark>, ô **Instance** chọn <mark>todo-ec2</mark>. **Private IP address** để trống (EIP gắn vào IP riêng chính của máy). Không tick **Allow this Elastic IP address to be reassociated**: tick ô này thì EIP có thể bị giật khỏi máy đang dùng nó mà không báo. Bấm **Associate**.

![Associate Elastic IP address: resource type Instance, chọn instance todo-ec2, không tick reassociation]({{ site.baseurl }}/assets/images/post_241/console-04-associate.jpg)

**Bước 4: xem lại máy.** Mở trang máy <mark>todo-ec2</mark>:

![Instance summary sau khi gắn: Public IPv4 address là Elastic IP 47.131.43.182, mục Elastic IP addresses ghi todo-eip, Auto-assigned IP address trống]({{ site.baseurl }}/assets/images/post_241/console-05-instance-eip.jpg)

**Public IPv4 address** giờ là địa chỉ EIP, mục **Elastic IP addresses** ghi <mark>todo-eip</mark>, còn **Auto-assigned IP address** là <mark>–</mark>: IP tự cấp cũ đã bị trả lại AWS. Tên **Public DNS** cũng đổi theo IP mới.

**Bước 5: stop rồi start lại.** Lặp lại bước 1 trên console: **Stop instance**, đợi <mark>Stopped</mark>, **Start instance**. Lần này **Public IPv4 address** giữ nguyên là địa chỉ EIP, kể cả lúc máy đang dừng (và lúc đó EIP vẫn tính tiền).

Sang **Bước chung** để kiểm tra bằng curl.

##### Cách 2: CLI

**Bước 2 và 3: cấp phát và gắn.**

```bash
ALLOC_ID=$(aws ec2 allocate-address --domain vpc \
  --tag-specifications 'ResourceType=elastic-ip,Tags=[{Key=Name,Value=todo-eip},{Key=Project,Value=aws-lab}]' \
  --query AllocationId --output text)
echo $ALLOC_ID
ASSOC_ID=$(aws ec2 associate-address --allocation-id $ALLOC_ID --instance-id $INSTANCE_ID \
  --query AssociationId --output text)
echo $ASSOC_ID
echo "ALLOC_ID=$ALLOC_ID" >> ~/aws-lab/ec2/instance.env
aws ec2 describe-addresses --allocation-ids $ALLOC_ID \
  --query "Addresses[0].{PublicIp: PublicIp, InstanceId: InstanceId, PrivateIp: PrivateIpAddress, Association: AssociationId}" \
  --output table
```

```
eipalloc-0abc1234def567890
eipassoc-0abc1234def567890
-----------------------------------------------
|              DescribeAddresses              |
+--------------+------------------------------+
|  Association |  eipassoc-0abc1234def567890  |
|  InstanceId  |  i-0abc1234def567890         |
|  PrivateIp   |  10.0.0.119                  |
|  PublicIp    |  13.215.98.162               |
+--------------+------------------------------+
```

- <mark>AllocationId</mark> (<mark>eipalloc-...</mark>) là ID của chính EIP, dùng để gắn và giải phóng. <mark>AssociationId</mark> (<mark>eipassoc-...</mark>) là ID của lần gắn, dùng để gỡ.
- <mark>--domain vpc</mark>: EIP cho VPC. Tham số này còn lại từ thời EC2-Classic, nay mọi EIP đều là loại VPC.
- <mark>PrivateIp</mark> 10.0.0.119 là IP riêng mà máy đã có từ bài 8: EIP được ánh xạ vào IP riêng đó, máy không hề biết IP công khai của nó (thử <mark>ip addr</mark> trên máy sẽ chỉ thấy 10.0.0.119).

**Bước 5: stop rồi start lại, có EIP.**

```bash
ip
aws ec2 stop-instances --instance-ids $INSTANCE_ID --query "StoppingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-stopped --instance-ids $INSTANCE_ID
ip
aws ec2 start-instances --instance-ids $INSTANCE_ID --query "StartingInstances[0].CurrentState.Name" --output text
aws ec2 wait instance-running --instance-ids $INSTANCE_ID
ip
```

```
running	13.215.98.162
stopping
stopped	13.215.98.162
pending
running	13.215.98.162
```

So với bước 1: IP không đổi qua cả ba trạng thái, kể cả lúc <mark>stopped</mark>.

##### Bước chung cho cả hai cách: dữ liệu còn, IP vẫn vậy

Gọi todo API qua EIP. Đợi khoảng nửa phút sau khi start để app khởi động.

```bash
EIP=$(aws ec2 describe-instances --instance-ids $INSTANCE_ID \
  --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
curl -s http://$EIP:8000/todos; echo
```

```
[{"id": 1, "title": "Học AWS trên EC2", "created_at": 1796642809}]
```

Todo tạo ở bài 8 vẫn còn sau hai lần stop/start, vì file <mark>/var/lib/todo/todos.json</mark> nằm trên ổ EBS, và ổ EBS sống qua stop/start. Nếu máy dùng instance store, dữ liệu đã mất.

Security Group không cần sửa: luật cổng 8000 lọc theo IP **nguồn** (laptop của bạn), không liên quan IP của máy.

**Tìm EIP đang để không.** Đây là lệnh nên chạy định kỳ trên tài khoản thật, vì EIP để không là tiền mất mà không ai dùng:

```bash
aws ec2 describe-addresses --query "Addresses[?AssociationId==null].[PublicIp,AllocationId]" --output text
```

Lúc này lệnh không in gì, vì EIP đang gắn vào máy. Chạy lại sau khi gỡ ở phần dọn sẽ thấy nó.

#### Dọn tài nguyên

**Bước 1: gỡ và giải phóng EIP.** Phải gỡ trước, rồi mới giải phóng.

Trên console: **Elastic IPs** → chọn <mark>todo-eip</mark> → **Actions** → **Disassociate Elastic IP address**.

![Menu Actions của Elastic IP: Release, Associate, Disassociate Elastic IP address]({{ site.baseurl }}/assets/images/post_241/console-06-actions.jpg)

Hộp thoại nhắc rằng gỡ xong EIP **vẫn thuộc tài khoản** (vẫn tính tiền). Bấm **Disassociate**.

![Hộp thoại Dissociate Elastic IP address: EIP vẫn còn được cấp phát cho tài khoản sau khi gỡ]({{ site.baseurl }}/assets/images/post_241/console-07-disassociate.jpg)

Chọn lại <mark>todo-eip</mark> → **Actions** → **Release Elastic IP addresses** → **Release**. Giải phóng rồi thì không lấy lại được đúng địa chỉ đó, nên đừng làm việc này với EIP đối tác đang whitelist.

![Hộp thoại Release Elastic IP addresses: todo-eip sẽ bị giải phóng]({{ site.baseurl }}/assets/images/post_241/console-08-release.jpg)

Bằng CLI:

```bash
source ~/aws-lab/ec2/instance.env
ASSOC_ID=$(aws ec2 describe-addresses --allocation-ids $ALLOC_ID --query "Addresses[0].AssociationId" --output text)
aws ec2 disassociate-address --association-id $ASSOC_ID
sleep 5
aws ec2 describe-instances --instance-ids $INSTANCE_ID --query "Reservations[0].Instances[0].PublicIpAddress" --output text
aws ec2 describe-addresses --query "Addresses[?AssociationId==null].[PublicIp,AllocationId]" --output text
aws ec2 release-address --allocation-id $ALLOC_ID
aws ec2 describe-addresses --query "length(Addresses)"
```

```
47.129.247.75
13.215.98.162	eipalloc-0abc1234def567890
0
```

Đọc từng dòng: gỡ EIP xong, máy (vẫn đang chạy) nhận ngay một IP tự cấp **mới** (<mark>47.129.247.75</mark>), không phải IP trước khi gắn EIP. Lệnh tìm EIP để không giờ thấy <mark>todo-eip</mark>. Sau <mark>release-address</mark>, tài khoản không còn EIP nào.

**Bước 2: dọn toàn bộ đợt bài 6–9.** Nếu không làm tiếp bài 10 ngay, xoá hết những gì bài 6 tới 9 đã tạo. Thứ tự đi ngược chiều phụ thuộc: máy và EIP trước (chúng dùng role, Security Group, subnet), rồi role, bucket, Security Group, cuối cùng là VPC.

Trên console:

1. **EC2** → **Instances** → chọn <mark>todo-ec2</mark> → **Instance state** → **Terminate (delete) instance** (ảnh ở cuối bài 8). Đợi trạng thái <mark>Terminated</mark>.
2. **IAM** → **Roles** → chọn <mark>todo-ec2-role</mark> → **Delete**, gõ tên role để xác nhận. Console gỡ policy và xoá instance profile đi kèm.
3. **S3** → chọn bucket <mark>todo-backup-...</mark> → **Empty** (gõ <mark>permanently delete</mark>), rồi **Delete** (gõ tên bucket).
4. **VPC** → **Your VPCs** → chọn <mark>todo-vpc</mark> → **Actions** → **Delete VPC** (ảnh ở cuối bài 6). Hộp thoại xoá luôn subnet, route table, Internet Gateway, endpoint và cả hai Security Group.

Bằng CLI, một khối lệnh làm hết, tra mọi thứ theo tag, tên và <mark>VPC_ID</mark> nên dùng được dù bạn dựng bằng cách nào:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/vpc/ids.env
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"

# 1. Máy và Elastic IP còn sót
for i in $(aws ec2 describe-instances --filters Name=tag:Project,Values=aws-lab \
    Name=instance-state-name,Values=pending,running,stopping,stopped \
    --query "Reservations[].Instances[].InstanceId" --output text); do
  aws ec2 terminate-instances --instance-ids $i --query "TerminatingInstances[0].CurrentState.Name" --output text
  aws ec2 wait instance-terminated --instance-ids $i
done
for a in $(aws ec2 describe-addresses --filters Name=tag:Project,Values=aws-lab \
    --query "Addresses[].AllocationId" --output text); do
  aws ec2 release-address --allocation-id $a
done

# 2. Role và instance profile: gỡ hết những gì gắn vào role rồi mới xoá được role
aws iam remove-role-from-instance-profile --instance-profile-name todo-ec2-role --role-name todo-ec2-role
aws iam delete-instance-profile --instance-profile-name todo-ec2-role
aws iam delete-role-policy --role-name todo-ec2-role --policy-name todo-backup
aws iam detach-role-policy --role-name todo-ec2-role \
  --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam delete-role --role-name todo-ec2-role

# 3. Bucket backup (--force xoá hết object rồi xoá bucket)
aws s3 rb s3://$BUCKET --force

# 4. Security Group: db trước vì nó tham chiếu app
aws ec2 delete-security-group --group-id $DB_SG --query Return
aws ec2 delete-security-group --group-id $APP_SG --query Return

# 5. VPC: endpoint, subnet, route table, Internet Gateway, rồi VPC
for ep in $(aws ec2 describe-vpc-endpoints --filters Name=vpc-id,Values=$VPC_ID \
    --query "VpcEndpoints[].VpcEndpointId" --output text); do
  aws ec2 delete-vpc-endpoints --vpc-endpoint-ids $ep --query "Unsuccessful" --output text
done
for s in $(aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC_ID --query "Subnets[].SubnetId" --output text); do
  aws ec2 delete-subnet --subnet-id $s
done
for rt in $(aws ec2 describe-route-tables --filters Name=vpc-id,Values=$VPC_ID \
    --query "RouteTables[?Associations[0].Main!=\`true\`].RouteTableId" --output text); do
  aws ec2 delete-route-table --route-table-id $rt
done
for igw in $(aws ec2 describe-internet-gateways --filters Name=attachment.vpc-id,Values=$VPC_ID \
    --query "InternetGateways[].InternetGatewayId" --output text); do
  aws ec2 detach-internet-gateway --internet-gateway-id $igw --vpc-id $VPC_ID
  aws ec2 delete-internet-gateway --internet-gateway-id $igw
done
aws ec2 delete-vpc --vpc-id $VPC_ID
```

```
delete: s3://todo-backup-111122223333-ap-southeast-1/backups/todos-20261207-112657.json
delete: s3://todo-backup-111122223333-ap-southeast-1/backups/todos-20261207-112123.json
remove_bucket: todo-backup-111122223333-ap-southeast-1
true
true
```

Đây là output lần chạy của tác giả, sau khi máy đã terminate và EIP đã release ở các bước trên, nên hai vòng lặp đầu không in gì. Lệnh IAM, xoá subnet, route table, gateway và VPC thành công thì im lặng; vòng xoá endpoint chỉ in khi có endpoint xoá không được. Hai chữ <mark>true</mark> là hai Security Group. Nếu một lệnh báo <mark>DependencyViolation</mark>, thường là còn tài nguyên bên trong (một máy chưa terminate xong, một Security Group lạ như <mark>launch-wizard-1</mark>): xoá nó rồi chạy lại khối lệnh, các bước đã xong sẽ chỉ báo "không tìm thấy".

**Kiểm tra đã sạch:**

```bash
aws ec2 describe-instances --filters Name=tag:Project,Values=aws-lab \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query "Reservations[].Instances[].InstanceId" --output text
aws ec2 describe-addresses --query "Addresses[].PublicIp" --output text
aws ec2 describe-volumes --filters Name=tag:Project,Values=aws-lab --query "Volumes[].VolumeId" --output text
aws ec2 describe-vpcs --filters Name=tag:Project,Values=aws-lab --query "Vpcs[].VpcId" --output text
aws iam list-roles --query "Roles[?starts_with(RoleName, 'todo')].RoleName" --output text
aws s3 ls | grep todo-backup
```

Cả sáu lệnh không in gì là tài khoản đã sạch. Máy đã terminate vẫn hiện trên console khoảng một giờ rồi tự biến mất, không tốn tiền.

Giữ lại thư mục <mark>~/aws-lab</mark> và <mark>~/todo</mark> trên laptop: các bài sau dùng lại script và file policy.

#### Lưu ý khi làm thật

- **Quên release EIP** sau khi xoá máy: khoản phí nhỏ nhưng chạy mãi. Chạy lệnh tìm EIP để không định kỳ, hoặc dùng Public IP Insights.
- **Nhầm EIP với IP tự cấp**: IP tự cấp mất khi stop. Đừng đưa IP tự cấp cho đối tác whitelist hay ghi vào DNS.
- **Đừng release rồi xin lại** EIP đang được whitelist: bạn sẽ nhận địa chỉ khác. AWS có cơ chế khôi phục EIP vừa release, nhưng không đảm bảo thành công.
- Có IP công khai không có nghĩa phải mở cổng: Security Group vẫn quyết định ai vào được.
- Hệ thống thật hiếm khi cần EIP cho máy chạy app: máy nằm trong private subnet sau ALB, ALB có tên DNS; IP nguồn cố định khi gọi ra ngoài thì đến từ EIP của NAT Gateway.
- Giảm phụ thuộc IPv4 công khai khi có thể: ALB, CloudFront, hoặc IPv6 cho những luồng hỗ trợ.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Máy đơn cần IP công khai không đổi sau stop/start | Elastic IP |
| Đối tác whitelist IP nguồn, app chạy ở private subnet | EIP gắn vào NAT Gateway |
| Failover nhanh sang máy dự phòng, giữ nguyên IP | Remap Elastic IP sang máy dự phòng |
| Hoá đơn có phí IPv4 dù máy đã stop | Elastic IP gắn vào máy đang stop hoặc để không |
| Giảm chi phí IPv4 công khai | Release EIP không dùng, đặt máy ở private subnet sau ALB, dùng IPv6 |
| Dữ liệu trên ổ gốc sau stop/start | Còn (EBS); IP tự cấp đổi, IP riêng giữ nguyên |
| Web app nhiều máy cần địa chỉ ổn định | Tên DNS của ALB + Route 53, không dùng EIP |

#### Câu hỏi ôn tập

**1.** Một máy EC2 ở public subnet dùng IP công khai tự cấp. Sau khi stop và start lại để đổi loại máy, khách hàng không gọi được API nữa. Nguyên nhân và cách khắc phục lâu dài?

- A. Security Group bị reset khi stop; thêm lại luật
- B. IP công khai tự cấp đã đổi; gắn Elastic IP hoặc trỏ khách hàng tới một tên DNS
- C. IP riêng đã đổi; cấu hình IP riêng tĩnh
- D. Ổ EBS bị xoá khi stop; khôi phục từ snapshot

<details markdown="1">
<summary>Đáp án</summary>

**B.** IP tự cấp được trả lại AWS khi stop. Security Group, IP riêng và ổ EBS đều còn nguyên qua stop/start.
</details>

**2.** Ứng dụng chạy trên nhiều máy EC2 trong private subnet, gọi API của một ngân hàng yêu cầu whitelist **một** IP nguồn. Giải pháp nào hợp lý?

- A. Gắn một Elastic IP cho mỗi máy và gửi ngân hàng cả danh sách
- B. Cho các máy đi ra Internet qua NAT Gateway có Elastic IP, gửi ngân hàng IP đó
- C. Đặt các máy vào public subnet với IP tự cấp
- D. Dùng tên DNS của ALB

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mọi traffic đi ra từ private subnet qua NAT mang IP của NAT. A không phải một IP và không hợp Auto Scaling. ALB nhận traffic **vào**, không phải IP nguồn của traffic đi ra (D sai).
</details>

**3.** Bộ phận tài chính thấy phí "public IPv4 address" vẫn phát sinh dù đội dev nói mọi máy thử nghiệm đã stop. Giải thích khả dĩ nhất?

- A. IP tự cấp vẫn tính tiền khi máy stop
- B. Có Elastic IP đang gắn vào máy đã stop hoặc để không, chưa release
- C. Security Group tính phí theo giờ
- D. Ổ EBS tính phí dưới tên IPv4

<details markdown="1">
<summary>Đáp án</summary>

**B.** EIP tính tiền tới khi release, kể cả khi máy stop. IP tự cấp tự mất khi stop (A sai). Ổ EBS cũng tốn tiền khi máy stop nhưng hiện dưới mục EBS, không phải IPv4.
</details>

**4.** Phát biểu nào đúng về Elastic IP?

- A. Dùng được ở mọi Region của tài khoản
- B. Gắn EIP vào máy thì máy giữ cả IP tự cấp cũ lẫn EIP trên cùng network interface
- C. Thuộc tài khoản cho tới khi release, gắn và chuyển được giữa các máy trong cùng Region
- D. Miễn phí khi đang gắn vào máy đang chạy

<details markdown="1">
<summary>Đáp án</summary>

**C.** EIP gắn với một Region (A sai), thay thế IP tự cấp (B sai), và mọi IPv4 công khai đều tính phí (D sai).
</details>

#### Tóm tắt

- IP công khai tự cấp đổi sau mỗi lần stop/start; IP riêng và ổ EBS thì giữ nguyên.
- Elastic IP là IPv4 công khai thuộc tài khoản: allocate, associate, disassociate, release. Gắn EIP thay thế IP tự cấp.
- Mọi IPv4 công khai đều tính tiền theo giờ; EIP tính cho tới khi release, kể cả lúc để không.
- Ưu tiên tên DNS; IP nguồn cố định cho máy ở private subnet thì dùng EIP của NAT Gateway.
- Bài tiếp theo: đặt todo API sau Application Load Balancer, để người dùng gọi một tên DNS ổn định dù phía sau có bao nhiêu máy.
