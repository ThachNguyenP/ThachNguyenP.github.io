---
layout: post
title:  "256. AWS cho backend developer (Bài 7: Security Group và Network ACL – tường lửa của VPC)."
date:   2026-11-30 08:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 7
---
[Bài trước]({{ site.baseurl }}/aws-services-part-38/) dựng VPC cho todo API: subnet, route table, Internet Gateway. Route table chỉ trả lời câu hỏi "gói tin **đi đường nào**". Câu hỏi "gói tin **có được đi không**" thuộc về hai lớp tường lửa: **Security Group** gắn vào từng tài nguyên, và **Network ACL** gắn vào cả subnet. Bài này tạo các Security Group mà bài 8 sẽ dùng cho EC2.

> **Trong bài này**
> - Bạn sẽ làm được: tạo Security Group chỉ mở cổng của app cho đúng IP của bạn, cho Security Group này tham chiếu Security Group khác, bằng console trước rồi bằng CLI; đọc lại luật; hiểu khi nào cần tới Network ACL.
> - Lab: 15 phút với console, thêm 10 phút nếu làm cả cách CLI. Chi phí: 0, Security Group và Network ACL miễn phí.
> - Đề thi: SAA-C03 D1 (thiết kế bảo mật mạng), một câu SG và NACL gần như chắc chắn có. CLF-C02 D2, DVA-C03 D2.

#### Là gì và giải quyết vấn đề gì

Trên VPS, bạn cấu hình tường lửa bằng ufw hay iptables trên từng máy, và dễ quên mình đã mở cổng nào. <mark>Security Group</mark> (SG) là tường lửa ảo gắn **vào từng tài nguyên** (EC2, RDS, ALB, ElastiCache, Lambda trong VPC...), cụ thể là vào network interface của tài nguyên. Nó quyết định traffic nào được vào (<mark>inbound</mark>) và ra (<mark>outbound</mark>).

Điểm mạnh nhất của SG: bạn mô tả quan hệ kiểu "chỉ app mới được nói chuyện với database" thay vì nhớ dải IP.

![Chuỗi Security Group: alb-sg nhận 443 từ Internet, app-sg nhận 8000 từ alb-sg, db-sg nhận 5432 từ app-sg]({{ site.baseurl }}/assets/images/post_256/sg-chain.svg)

#### Khái niệm cần nhớ

- **Chỉ có luật cho phép (allow)**, không có luật từ chối. SG mới tạo chặn mọi inbound và cho phép mọi outbound.
- **Stateful**: một kết nối đã được phép đi vào thì phản hồi của nó tự được đi ra, không cần luật outbound tương ứng. Ngược lại cũng vậy.
- **Nguồn là một SG khác**: luật có thể ghi "cho phép từ mọi tài nguyên mang <mark>app-sg</mark>". Thêm bớt máy, đổi IP, luật vẫn đúng.
- **Nhiều SG trên một tài nguyên**: quyền là phép **cộng** của mọi luật. Vì không có deny, không có chuyện luật này "đè" luật kia.
- **Một luật** gồm: giao thức, cổng hoặc dải cổng, và nguồn (inbound) hoặc đích (outbound) là CIDR, SG khác hoặc prefix list.
- **Network ACL (NACL)**: danh sách luật ở **biên subnet**, có cả **allow và deny**, **stateless**, xét luật theo **số thứ tự** từ nhỏ đến lớn và dừng ở luật khớp đầu tiên. NACL mặc định của VPC cho phép tất cả, nên thường bạn không phải đụng vào.

| | Security Group | Network ACL |
|---|---|---|
| Gắn vào | Tài nguyên (network interface) | Subnet |
| Loại luật | Chỉ allow | Allow và deny |
| Trạng thái | Stateful | Stateless: phải mở cả chiều về |
| Cách xét | Gộp mọi luật | Theo số thứ tự, khớp đầu tiên thì dừng |
| Mặc định | Inbound chặn hết, outbound mở hết | NACL mặc định mở hết cả hai chiều |
| Dùng khi | Luôn luôn | Chặn cứng một IP hay dải IP, lớp phòng thủ thứ hai |

**Stateless nghĩa là gì trong thực tế.** Khi trình duyệt gọi cổng 443 của server, gói tin trả lời đi về cổng nguồn của client, là một cổng ngẫu nhiên trong dải **ephemeral** (tạm thời, khoảng 1024 tới 65535). SG nhớ kết nối nên tự cho phản hồi đi ra. NACL không nhớ gì, nên nếu bạn tự viết NACL, phải có luật outbound cho dải cổng ephemeral, nếu không phản hồi bị chặn và client thấy timeout.

#### Khi nào dùng, khi nào không

Tài nguyên nào trong VPC cũng phải có SG, nên câu hỏi thực tế là thiết kế thế nào: **một SG cho mỗi vai trò** (alb, app, db, cache), và cho chúng tham chiếu nhau như hình ở trên. Chỉ SG của ALB mở ra Internet.

SG không chặn được một IP cụ thể vì không có luật deny. Cần chặn một IP hay dải IP đang tấn công thì dùng NACL (chặn ở mức mạng) hoặc AWS WAF (chặn ở mức HTTP, gắn vào ALB hay CloudFront).

#### Chi phí

Security Group và Network ACL **miễn phí**. Có giới hạn số luật mỗi SG và số SG mỗi network interface; giới hạn này nâng được, tra Service Quotas khi cần thay vì nhớ số.

#### Lab: Security Group cho todo API

Dùng lại VPC <mark>todo-vpc</mark> của bài 6. Ta tạo hai SG: <mark>todo-app-sg</mark> cho máy chạy todo API (bài 8), chỉ mở cổng 8000 cho đúng IP của bạn, và <mark>todo-db-sg</mark> cho database (bài 16), chỉ nhận kết nối từ những gì mang <mark>todo-app-sg</mark>. Như bài 6, có hai cách; **chỉ làm một cách**, vì AWS không cho hai SG trùng tên trong cùng VPC.

##### Cách 1: Console

Security Group nằm trong cả VPC console lẫn EC2 console, là cùng một thứ. Gõ **EC2** vào ô tìm kiếm, ở menu trái chọn **Network & Security** → **Security Groups**, bấm **Create security group**.

**Bước 1: thông tin cơ bản.** **Security group name** gõ <mark>todo-app-sg</mark> (tên không sửa được sau khi tạo), **Description** gõ <mark>todo API on EC2</mark>, **VPC** chọn <mark>todo-vpc</mark>. Đừng để VPC mặc định: chọn nhầm thì SG nằm ở default VPC và không gắn được vào máy trong <mark>todo-vpc</mark>.

![Create security group: tên todo-app-sg, mô tả todo API on EC2, VPC todo-vpc]({{ site.baseurl }}/assets/images/post_256/console-01-basic.jpg)

**Bước 2: luật inbound.** Ở **Inbound rules** bấm **Add rule**: **Type** <mark>Custom TCP</mark>, **Port range** <mark>8000</mark>, **Source type** <mark>My IP</mark>. Console tự điền IP công khai hiện tại của bạn dạng <mark>x.x.x.x/32</mark>, <mark>/32</mark> là đúng một địa chỉ. **Description** gõ <mark>my-laptop</mark> để sau này biết luật này của ai.

![Inbound rule: Custom TCP cổng 8000, Source type My IP, mô tả my-laptop]({{ site.baseurl }}/assets/images/post_256/console-02-inbound.jpg)

Không thêm luật nào cho cổng 22: bài 8 vào máy bằng Session Manager, không cần SSH. **Outbound rules** để nguyên luật mặc định (All traffic tới <mark>0.0.0.0/0</mark>). Cuối form, ở **Tags**, thêm <mark>Project</mark> = <mark>aws-lab</mark>. Bấm **Create security group**.

![Trang chi tiết todo-app-sg sau khi tạo: 1 luật inbound, 1 luật outbound]({{ site.baseurl }}/assets/images/post_256/console-03-created.jpg)

Ghi lại **Security group ID** (dạng <mark>sg-...</mark>), bước sau cần tới.

**Bước 3: SG cho database, tham chiếu SG của app.** Bài 16 mới tạo RDS, nhưng SG có thể chuẩn bị trước. Quay lại **Security Groups** → **Create security group**: tên <mark>todo-db-sg</mark>, mô tả <mark>PostgreSQL for todo API</mark>, VPC <mark>todo-vpc</mark>. Inbound rule: **Type** <mark>PostgreSQL</mark> (console tự điền TCP 5432), **Source type** <mark>Custom</mark>, ô **Source** gõ <mark>sg-</mark> rồi chọn <mark>todo-app-sg</mark> trong danh sách hiện ra. Thêm tag <mark>Project</mark> = <mark>aws-lab</mark>, bấm **Create security group**.

![Inbound rule của todo-db-sg: PostgreSQL 5432, nguồn là ID của todo-app-sg]({{ site.baseurl }}/assets/images/post_256/console-04-db-rule.jpg)

Luật này đọc là: "cổng 5432 của database chỉ nhận kết nối từ tài nguyên mang <mark>todo-app-sg</mark>". Laptop của bạn, dù đúng IP, cũng không vào thẳng được database.

**Bước 4: xem NACL mặc định.** Mở **VPC** console → **Network ACLs**, lọc theo VPC <mark>todo-vpc</mark>. Có đúng một NACL, cột **Default** là <mark>Yes</mark>, gắn với cả 4 subnet. Chọn nó, mở tab **Inbound rules**:

![NACL mặc định của todo-vpc: luật 100 Allow mọi traffic, luật * Deny]({{ site.baseurl }}/assets/images/post_256/console-05-nacl.jpg)

Luật 100 cho phép mọi thứ. Luật <mark>*</mark> cuối cùng chặn những gì không khớp luật nào, nhưng vì luật 100 đã khớp tất cả nên nó không bao giờ được dùng tới. Tab **Outbound rules** giống hệt. Chỉ xem, đừng sửa.

##### Cách 2: CLI

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
cd ~/aws-lab/vpc && source ids.env
MY_IP=$(curl -s https://checkip.amazonaws.com)
echo $MY_IP
```

<mark>checkip.amazonaws.com</mark> trả về IP công khai của mạng bạn đang ngồi, chính là thứ console điền khi bạn chọn **My IP**. Ở nhà, IP này có thể đổi sau vài ngày; cách cập nhật ở cuối lab.

**Bước 1: SG cho app**

```bash
APP_SG=$(aws ec2 create-security-group --group-name todo-app-sg \
  --description "todo API on EC2" --vpc-id $VPC_ID \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-app-sg},{Key=Project,Value=aws-lab}]' \
  --query GroupId --output text)
echo $APP_SG
```

**Bước 2: mở cổng 8000 cho riêng IP của bạn**

```bash
aws ec2 authorize-security-group-ingress --group-id $APP_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8000,ToPort=8000,IpRanges=[{CidrIp=$MY_IP/32,Description=my-laptop}]" \
  --query Return
```

```
true
```

Bỏ <mark>--query Return</mark> thì lệnh in cả luật vừa tạo dạng JSON.

**Bước 3: SG cho database, tham chiếu SG của app**

```bash
DB_SG=$(aws ec2 create-security-group --group-name todo-db-sg \
  --description "PostgreSQL for todo API" --vpc-id $VPC_ID \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-db-sg},{Key=Project,Value=aws-lab}]' \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $DB_SG \
  --protocol tcp --port 5432 --source-group $APP_SG --query Return
```

<mark>--source-group</mark> là ô **Source** chọn <mark>sg-...</mark> trên console.

**Bước 4: xem NACL mặc định**

```bash
aws ec2 describe-network-acls --filters Name=vpc-id,Values=$VPC_ID Name=default,Values=true \
  --query "NetworkAcls[0].Entries[].[Egress,RuleNumber,Protocol,RuleAction,CidrBlock]" --output table
```

```
------------------------------------------------------
|                 DescribeNetworkAcls                |
+--------+--------+-----+---------+------------------+
|  True  |  100   |  -1 |  allow  |  0.0.0.0/0       |
|  True  |  32767 |  -1 |  deny   |  0.0.0.0/0       |
|  False |  100   |  -1 |  allow  |  0.0.0.0/0       |
|  False |  32767 |  -1 |  deny   |  0.0.0.0/0       |
+--------+--------+-----+---------+------------------+
```

Luật <mark>*</mark> trên console thật ra là luật số <mark>32767</mark>. <mark>Egress</mark> True là outbound, False là inbound; giao thức <mark>-1</mark> là mọi giao thức.

##### Bước chung cho cả hai cách: lưu ID và đọc lại luật

Tra ID của hai SG theo tên, ghi vào <mark>ids.env</mark> (dòng <mark>grep -v</mark> xoá ID cũ nếu bạn chạy lại):

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
cd ~/aws-lab/vpc && source ids.env
gid() { aws ec2 describe-security-groups --filters Name=vpc-id,Values=$VPC_ID Name=group-name,Values=$1 --query "SecurityGroups[0].GroupId" --output text; }
grep -v '_SG=' ids.env > ids.tmp; mv ids.tmp ids.env
echo "APP_SG=$(gid todo-app-sg)" >> ids.env
echo "DB_SG=$(gid todo-db-sg)" >> ids.env
source ids.env

aws ec2 describe-security-group-rules --filters Name=group-id,Values=$APP_SG,$DB_SG \
  --query "SecurityGroupRules[].[GroupId,IsEgress,IpProtocol,FromPort,ToPort,CidrIpv4 || ReferencedGroupInfo.GroupId]" \
  --output table
```

```
----------------------------------------------------------------------------------
|                           DescribeSecurityGroupRules                           |
+-----------------------+--------+------+-------+-------+------------------------+
|  sg-0abc1234def5000f1 |  True  |  -1  |  -1   |  -1   |  0.0.0.0/0             |
|  sg-0abc1234def5000f2 |  True  |  -1  |  -1   |  -1   |  0.0.0.0/0             |
|  sg-0abc1234def5000f1 |  False |  tcp |  8000 |  8000 |  203.0.113.10/32       |
|  sg-0abc1234def5000f2 |  False |  tcp |  5432 |  5432 |  sg-0abc1234def5000f1  |
+-----------------------+--------+------+-------+-------+------------------------+
```

Bốn dòng, thứ tự có thể khác (IP ở dòng thứ ba sẽ là IP của bạn):

- Hai luật outbound (<mark>IsEgress</mark> là True), mọi giao thức, mọi cổng, đích <mark>0.0.0.0/0</mark>. Đây là luật mặc định của mỗi SG mới.
- Một luật inbound của <mark>todo-app-sg</mark>: tcp 8000 từ IP của bạn.
- Một luật inbound của <mark>todo-db-sg</mark>: tcp 5432 từ <mark>sg-0abc1234def5000f1</mark>, chính là ID của <mark>todo-app-sg</mark>.

**Khi IP của bạn đổi.** Trên console: mở <mark>todo-app-sg</mark> → **Edit inbound rules** → ở luật cổng 8000 chọn lại **Source type** <mark>My IP</mark> → **Save rules**. Bằng CLI, xoá luật cũ và thêm luật mới:

```bash
OLD_RULE=$(aws ec2 describe-security-group-rules --filters Name=group-id,Values=$APP_SG \
  --query "SecurityGroupRules[?IsEgress==\`false\`].SecurityGroupRuleId" --output text)
aws ec2 revoke-security-group-ingress --group-id $APP_SG --security-group-rule-ids $OLD_RULE --query Return
MY_IP=$(curl -s https://checkip.amazonaws.com)
aws ec2 authorize-security-group-ingress --group-id $APP_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8000,ToPort=8000,IpRanges=[{CidrIp=$MY_IP/32,Description=my-laptop}]" \
  --query Return
```

#### Dọn tài nguyên

**Làm tiếp bài 8**: giữ nguyên, SG không tốn tiền.

**Dừng ở đây**: xoá SG của database trước, vì nó đang tham chiếu SG của app (AWS từ chối xoá SG đang được SG khác tham chiếu hay đang gắn vào tài nguyên). Trên console: **Security Groups** → chọn <mark>todo-db-sg</mark> → **Actions** → **Delete security groups**, rồi làm lại với <mark>todo-app-sg</mark>. Bằng CLI:

```bash
source ~/aws-lab/vpc/ids.env
aws ec2 delete-security-group --group-id $DB_SG --query Return
aws ec2 delete-security-group --group-id $APP_SG --query Return
```

Sau đó dọn VPC theo phần dọn của bài 6. Nếu xoá VPC bằng console thì khỏi xoá SG trước: hộp thoại **Delete VPC** xoá luôn các SG bên trong.

#### Lưu ý khi làm thật

- Đừng mở <mark>0.0.0.0/0</mark> cho SSH, RDP hay cổng database. Đây là lỗi kinh điển, và các bot quét cổng sẽ tìm ra trong vài phút.
- Tham chiếu SG theo SG khác thay vì IP, cấu hình không hỏng khi máy đổi địa chỉ hay khi Auto Scaling thêm máy.
- Đặt tên và mô tả rõ ràng. Một đống SG tên <mark>launch-wizard-1</mark> sau này không ai dám xoá.
- Sửa luật có hiệu lực gần như ngay lập tức và áp cho mọi tài nguyên mang SG đó; cẩn thận với SG dùng chung.
- SG thuộc về một VPC. Tham chiếu SG ở VPC khác chỉ được trong một số trường hợp (như VPC peering cùng Region).
- Kết nối **timeout** thường là bị chặn (SG, NACL, route); kết nối **bị từ chối ngay** (connection refused) nghĩa là gói tin đã tới máy nhưng không có process nào nghe cổng đó. Phân biệt hai trường hợp này tiết kiệm rất nhiều thời gian gỡ lỗi.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Chặn một IP hay dải IP cụ thể | Network ACL (luật deny), hoặc WAF với traffic HTTP |
| Database chỉ nhận kết nối từ tầng app | SG của database có nguồn là SG của app |
| Đã mở inbound trên NACL, client vẫn timeout | NACL stateless: thiếu luật outbound cho cổng ephemeral 1024–65535 |
| Đã mở inbound trên SG, có cần mở outbound cho phản hồi | Không, SG stateful |
| Luật NACL số 100 allow, số 200 deny cùng nguồn | Allow thắng, vì xét theo số nhỏ trước và dừng ở luật khớp đầu tiên |
| Một tài nguyên mang nhiều SG | Quyền là hợp của mọi luật |
| SG có luật deny không | Không, chỉ allow |

#### Câu hỏi ôn tập

**1.** Ứng dụng web chạy sau ALB, database RDS ở private subnet. Cách cấu hình nào an toàn và ít phải bảo trì nhất cho SG của RDS?

- A. Inbound 5432 từ 0.0.0.0/0
- B. Inbound 5432 từ CIDR của VPC
- C. Inbound 5432 từ Security Group của các máy ứng dụng
- D. Inbound 5432 từ IP riêng của từng máy ứng dụng

<details markdown="1">
<summary>Đáp án</summary>

**C.** Chỉ tài nguyên mang SG của app vào được, và luật không đổi khi máy được thêm bớt. B mở cho mọi thứ trong VPC, D phải sửa mỗi khi máy đổi.
</details>

**2.** Đội vận hành phát hiện một dải IP đang dò quét ứng dụng và muốn chặn ngay ở mức subnet. Dùng gì?

- A. Thêm luật deny vào Security Group
- B. Thêm luật deny có số thứ tự nhỏ vào Network ACL của subnet
- C. Xoá route tới Internet Gateway
- D. Đổi Security Group của ALB

<details markdown="1">
<summary>Đáp án</summary>

**B.** SG không có luật deny (A không tồn tại). C làm sập luôn ứng dụng. NACL xét theo số thứ tự, nên luật deny phải có số nhỏ hơn luật allow.
</details>

**3.** Một subnet dùng NACL tự tạo: inbound cho phép tcp 443 từ 0.0.0.0/0, outbound cho phép tcp 443 tới 0.0.0.0/0. SG của web server cho phép inbound 443. Người dùng truy cập bị timeout. Nguyên nhân?

- A. SG thiếu luật outbound 443
- B. NACL thiếu luật outbound cho dải cổng ephemeral 1024–65535
- C. Thiếu Internet Gateway
- D. NACL cần luật inbound cho cổng 80

<details markdown="1">
<summary>Đáp án</summary>

**B.** Phản hồi đi về cổng ephemeral của client, không phải cổng 443. NACL stateless nên phải mở rõ. SG thì stateful, không cần luật outbound cho phản hồi (A sai).
</details>

**4.** Phát biểu nào đúng về Security Group?

- A. Stateless, xét luật theo số thứ tự
- B. Stateful, chỉ có luật allow, gắn vào network interface của tài nguyên
- C. Gắn vào subnet, có cả allow và deny
- D. Mặc định cho phép mọi inbound

<details markdown="1">
<summary>Đáp án</summary>

**B.** A và C mô tả Network ACL. SG mới tạo chặn mọi inbound (D sai).
</details>

#### Tóm tắt

- <mark>Security Group</mark>: tường lửa stateful, chỉ allow, gắn theo tài nguyên. Thiết kế theo vai trò, SG này tham chiếu SG kia.
- <mark>Network ACL</mark>: ở biên subnet, stateless, có deny, xét theo số thứ tự. Dùng khi cần chặn cứng; nhớ cổng ephemeral.
- Không bao giờ mở cổng quản trị hay database ra toàn Internet; quản trị máy bằng Session Manager.
- Bài tiếp theo: chạy todo API trên EC2 trong VPC này, với SG vừa tạo.
