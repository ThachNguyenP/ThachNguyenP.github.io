---
layout: post
title:  "236. AWS cho backend developer (Bài 13: EC2 phần 2: chạy todo API bằng systemd, vào máy bằng Session Manager)."
date:   2026-11-30 10:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2, Systems Manager, Session Manager, Run Command, systemd, IAM Role, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 13
---
Bài 12 tạo máy EC2 chạy nginx, vào máy bằng SSH với file key. Cách đó chạy được, nhưng có ba vấn đề khi đưa một API thật lên:

1. **App chạy bằng tay thì dừng theo phiên làm việc của bạn.** Gõ `python3 app.py` trong phiên SSH, đóng terminal là app tắt. Máy reboot thì app cũng không tự chạy lại.
2. **Cổng 22 mở ra Internet** và **file key** nằm trên laptop của từng người. Người nghỉ việc thì phải đi thu hồi key. Ai SSH vào làm gì cũng không có ghi chép.
3. **Muốn chạy một lệnh trên máy** (đổi cấu hình, xem log) thì phải SSH vào từng máy.

Bài này đưa **todo API** (viết ở Bài 4) lên EC2 cho đúng cách: user data cài app thành **service systemd**, máy có **IAM role**, và bạn vào máy bằng **Session Manager**: không cổng 22, không file key, mọi phiên đều có ghi chép. Bạn cũng sẽ chạy lệnh từ xa bằng **Run Command** và mở API qua **port forwarding** mà không cần mở cổng.

> **Trong bài này**
> - Bạn sẽ làm được: viết user data cài một app Python thành service systemd chạy bằng user riêng; tạo role và instance profile cho EC2; vào máy bằng Session Manager trên console và CLI; chuyển cổng 8000 của máy về laptop; chạy lệnh từ xa bằng Run Command; đọc credential tạm của role từ trong máy; chứng minh app tự chạy lại khi bị kill và khi máy reboot; làm lại tất cả bằng Terraform.
> - Lab: 60 phút. Chi phí: khoảng **0,03 USD** (một máy `t4g.micro` trong khoảng một giờ, máy Terraform vài phút, mỗi máy cộng 0,005 USD/giờ cho IPv4 public). Session Manager và Run Command miễn phí với EC2.
> - Đề thi SAA-C03: D1 (bảo mật), D2 (bền vững). Đề hay hỏi cách bỏ bastion và cổng 22, cách cấp quyền AWS cho code trong EC2, và vì sao máy không hiện trong Systems Manager.

> **Thuật ngữ trong bài**
> - **systemd**: chương trình quản lý tiến trình của Linux. Mỗi app khai báo bằng một **unit file**; systemd chạy app khi máy boot, chạy lại app khi nó dừng bất ngờ, và gom log của app.
> - **AWS Systems Manager (SSM)**: bộ công cụ quản lý máy của AWS. Bài này dùng ba phần: Fleet Manager (danh sách máy), **Session Manager** (mở shell vào máy) và **Run Command** (chạy lệnh từ xa).
> - **SSM Agent**: chương trình chạy sẵn trong Amazon Linux, tự gọi ra Systems Manager để nhận việc.
> - **Instance profile**: "vỏ" chứa một IAM role để gắn vào EC2 (Bài 6). Console tạo tự động, CLI và Terraform phải tạo riêng.
> - **Port forwarding**: chuyển một cổng trên máy EC2 về một cổng trên laptop, đi qua Session Manager.
> - **`ssm-user`**: user Linux mà Session Manager dùng cho phiên của bạn. Agent tự tạo ở phiên đầu tiên.

#### 1. Từ "chạy tay" tới "service"

Trên VPS, nhiều người chạy app bằng `nohup python3 app.py &` hoặc trong `screen`. Cách đó thiếu mọi thứ một app production cần:

| Câu hỏi | `nohup python3 app.py &` | Service systemd |
|---|---|---|
| Đóng terminal thì sao? | Thường sống, nhưng dễ quên `nohup` | Không liên quan tới terminal |
| App crash thì sao? | Chết luôn | `Restart=always`: chạy lại sau 2 giây |
| Máy reboot thì sao? | App không tự chạy lại | `enable`: app chạy cùng lúc máy khởi động |
| Chạy bằng user nào? | User của bạn, hay tệ hơn là root | User riêng `todo`, không đăng nhập được |
| Log ở đâu? | File `nohup.out` tự xoay xở | `journalctl -u todo-api`, có thời gian, tự xoay vòng |
| Cấu hình ở đâu? | Biến môi trường gõ tay | File `/etc/todo-api.env`, tách khỏi code |

Bài 12 kết luận: user data chỉ chạy **một lần**. Vậy việc của user data là **cài đặt** (tạo user, chép code, viết unit file), còn việc **chạy app ở mỗi lần boot** giao cho systemd.

#### 2. Bốn cách vào một máy EC2

Bấm **Connect** trên trang chi tiết của máy, console đưa ra bốn lựa chọn:

![Trang Connect to Linux instance: Instance info gồm instance i-0030f5146dd4f458d (todo-api), State Running, Status 3/3 checks passed, VPC, Subnet, Security group todo-api-sg. Tab In web browser với bốn lựa chọn: EC2 Instance Connect (Public subnet access, Managed SSH keys), EC2 Instance Connect Endpoint (Private subnet access), SSM Session Manager (Maximum security, IAM authentication), EC2 Serial Console (Direct, Troubleshoot)]({{ site.baseurl }}/assets/images/post_236/console-01-connect-options.jpg)

| Cách | Đi qua đâu | Cần mở cổng vào? | Xác thực | Khi nào dùng |
|---|---|---|---|---|
| **SSH** với key pair (Bài 12) | Internet → cổng 22 | **Có**, 22 | File private key | Máy cá nhân, lab nhanh. Tránh trên production |
| **EC2 Instance Connect** | Internet → cổng 22 | **Có**, 22 (từ dải IP của dịch vụ nếu dùng trên trình duyệt) | IAM, AWS đẩy một key tạm chỉ dùng được trong 60 giây | Không muốn quản lý file key, máy có IP public |
| **EC2 Instance Connect Endpoint** | Endpoint trong VPC → cổng 22 | 22, nhưng chỉ từ endpoint | IAM + key tạm | Máy private, muốn dùng SSH quen thuộc |
| **Session Manager** | Agent trong máy **tự gọi ra** HTTPS 443 | **Không** | IAM | **Mặc định cho production**: không cổng, không key, có log |
| **Serial Console** | Cổng serial ảo | Không | IAM + mật khẩu Linux | Máy hỏng mạng, không boot được. Phải bật ở cấp tài khoản |

Điểm khác biệt quan trọng nhất của Session Manager nằm ở chiều kết nối:

![Sơ đồ Session Manager: laptop gọi AWS Systems Manager qua HTTPS 443 bằng quyền IAM của bạn (ssm:StartSession, SendCommand). SSM Agent trong máy EC2 todo-api tự gọi ra Systems Manager qua HTTPS 443, nhận lệnh qua kết nối đó. Máy không có key pair, Security Group todo-api-sg chỉ cho vào cổng 8000 từ IP laptop, không có 22, nên ssh cổng 22 bị chặn. Trong máy có systemd chạy todo-api.service bằng user todo, và role todo-api-ec2 gắn qua instance profile với policy AmazonSSMManagedInstanceCore; không có role này máy không hiện trong Systems Manager. Ghi chú: máy ở subnet private không có NAT thì thêm ba interface endpoint ssm, ssmmessages, ec2messages]({{ site.baseurl }}/assets/images/post_236/ssm-flow.svg)

Không ai kết nối **vào** máy. SSM Agent kết nối **ra** Systems Manager (giống trình duyệt gọi một trang web), rồi nhận lệnh qua kết nối đó. Vì vậy Security Group không cần mở cổng nào cho việc quản trị. Để agent làm được việc này, máy cần ba thứ:

1. **SSM Agent** đang chạy. Amazon Linux 2023, Ubuntu bản AMI của AWS và Windows của AWS có sẵn.
2. **Đường ra** tới endpoint của SSM: qua Internet Gateway (subnet public), NAT Gateway, hoặc VPC endpoint (Bài 9).
3. **Quyền**: máy gắn role có policy `AmazonSSMManagedInstanceCore`.

Thiếu một trong ba, máy không hiện trong Systems Manager và nút Connect của Session Manager bị xám.

#### 3. Chuẩn bị: user data và role

##### 3.1. User data cài todo API

File `infra/ec2-api/userdata.sh.tftpl` dùng chung cho CLI và Terraform. Hai chỗ `${...}` là chỗ trống, sẽ được thay bằng code của app và số phiên bản:

```bash
#!/bin/bash
# User data: cài todo API thành một service systemd. Chạy một lần, bằng root.
set -euo pipefail

# 1. User riêng cho app: không đăng nhập được, không phải root
useradd --system --no-create-home --shell /sbin/nologin todo
mkdir -p /opt/todo /var/lib/todo
chown todo:todo /var/lib/todo

# 2. Code (chính là api/app.py của Bài 4)
cat > /opt/todo/app.py <<'PY'
${app_py}
PY

# 3. Cấu hình, tách khỏi code
cat > /etc/todo-api.env <<'ENV'
PORT=8000
DATA_FILE=/var/lib/todo/todos.json
APP_VERSION=${app_version}
ENV

# 4. Service systemd: tự chạy khi boot, tự khởi động lại khi chết
cat > /etc/systemd/system/todo-api.service <<'UNIT'
[Unit]
Description=todo API
After=network-online.target
Wants=network-online.target

[Service]
User=todo
EnvironmentFile=/etc/todo-api.env
ExecStart=/usr/bin/python3 /opt/todo/app.py
Restart=always
RestartSec=2
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/todo
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now todo-api
```

Ba quyết định trong script:

- **Code thuộc root, dữ liệu thuộc `todo`.** `app.py` nằm ở `/opt/todo`, chỉ root sửa được. App chạy bằng user `todo`, chỉ ghi được vào `/var/lib/todo`. Nếu app bị khai thác, kẻ tấn công không sửa được code.
- **`<<'PY'` có dấu nháy.** Bash sẽ không thay biến trong đoạn code Python. Thiếu dấu nháy, mọi chữ `$` trong code bị bash hiểu sai.
- **`set -euo pipefail`**: lệnh nào lỗi thì script dừng ngay, thay vì chạy tiếp với trạng thái nửa vời. Lỗi sẽ nằm trong `/var/log/cloud-init-output.log`.

Unit file, từng dòng:

| Dòng | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `After=` / `Wants=network-online.target` | Đợi mạng sẵn sàng rồi mới chạy app | Có | App không cần mạng lúc khởi động thì bỏ |
| `User=` | User Linux chạy app | `todo` | Không bao giờ để root |
| `EnvironmentFile=` | File chứa biến môi trường, mỗi dòng `KEY=value` | `/etc/todo-api.env` | Bí mật (mật khẩu DB) không đặt ở đây: dùng Parameter Store / Secrets Manager (Bài 34) |
| `ExecStart=` | Lệnh chạy app, phải là đường dẫn tuyệt đối | `/usr/bin/python3 /opt/todo/app.py` | Production Python thường chạy qua `gunicorn` |
| `Restart=` | Khi nào chạy lại | `always`: app dừng vì bất kỳ lý do gì cũng được chạy lại | `on-failure`: không chạy lại nếu app tự thoát với mã 0 |
| `RestartSec=` | Đợi bao lâu trước khi chạy lại | `2` giây | Tăng nếu app hay dừng vì một phụ thuộc (như DB) chưa sẵn sàng |
| `NoNewPrivileges=` | App không thể leo quyền (ví dụ qua `sudo`, file setuid) | `true` | Không đổi |
| `ProtectSystem=strict` | Toàn bộ hệ thống file **chỉ đọc** với app | `strict` | `full` nếu app cần ghi nhiều chỗ (nên tránh) |
| `ReadWritePaths=` | Ngoại lệ của dòng trên: chỗ app được ghi | `/var/lib/todo` | Thêm thư mục log, upload nếu cần |
| `PrivateTmp=` | App có `/tmp` riêng, không thấy `/tmp` của tiến trình khác | `true` | Không đổi |
| `WantedBy=multi-user.target` | `enable` gắn service vào trạng thái boot bình thường | Có | Không đổi |

User data tối đa **16 KB**. File này khoảng 4,3 KB vì app nhỏ. App thật không nhét code vào user data: user data chỉ tải bản build (từ S3, từ registry) rồi chạy. Bài này giữ cách nhét thẳng cho dễ thấy từng bước.

##### 3.2. Role cho máy

Bài 6 đã tạo role `todo-api-ec2` rồi xoá ở cuối bài. Giờ tạo lại, lần này với policy cho SSM:

| Mảnh | Giá trị | Nghĩa là gì |
|---|---|---|
| Trust policy | `Principal: ec2.amazonaws.com`, `Action: sts:AssumeRole` | Chỉ dịch vụ EC2 được "đội" role này |
| Permissions | `AmazonSSMManagedInstanceCore` (AWS quản lý) | Đủ để agent đăng ký máy (`ssm:UpdateInstanceInformation`), mở kênh phiên (`ssmmessages:*`) và nhận lệnh (`ec2messages:*`). Không có quyền đọc S3 hay DB nào của bạn |
| Instance profile | `todo-api-ec2`, chứa role cùng tên | Thứ thật sự gắn vào máy |

Sau này app cần đọc S3 hay DynamoDB thì **thêm policy vào chính role này**. Code dùng boto3 tự lấy credential từ role (Bài 3, mục 5), không cần access key.

#### 4. Tạo máy bằng CLI

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
MYIP=$(curl -s https://checkip.amazonaws.com)
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)
```

##### 4.1. Role, instance profile và Security Group

`ec2-trust.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ec2.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
```

```bash
aws iam create-role --role-name todo-api-ec2 --assume-role-policy-document file://ec2-trust.json \
  --tags Key=Project,Value=aws-lab --query Role.Arn --output text
aws iam attach-role-policy --role-name todo-api-ec2 \
  --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam create-instance-profile --instance-profile-name todo-api-ec2 --query InstanceProfile.Arn --output text
aws iam add-role-to-instance-profile --instance-profile-name todo-api-ec2 --role-name todo-api-ec2

SG=$(aws ec2 create-security-group --group-name todo-api-sg \
  --description "todo API 8000 from my IP, no SSH" --vpc-id $VPC \
  --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=todo-api-sg},{Key=Project,Value=aws-lab}]" \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SG --ip-permissions \
  "IpProtocol=tcp,FromPort=8000,ToPort=8000,IpRanges=[{CidrIp=$MYIP/32,Description=api from my laptop}]" \
  --query "SecurityGroupRules[].[FromPort,ToPort,CidrIpv4]" --output text
```

```
arn:aws:iam::111122223333:role/todo-api-ec2
arn:aws:iam::111122223333:instance-profile/todo-api-ec2
8000	8000	203.0.113.25/32
```

Security Group chỉ có **một** rule vào: cổng 8000 cho laptop của bạn. Không có 22.

##### 4.2. Điền user data và tạo máy

Thay hai chỗ trống trong template bằng code thật (chạy ở thư mục gốc của repo `aws-todo`):

```bash
python3 - <<'EOF'
t = open('infra/ec2-api/userdata.sh.tftpl').read()
app = open('api/app.py').read().rstrip('\n')
open('userdata.sh', 'w').write(t.replace('${app_py}', app).replace('${app_version}', 'v1'))
EOF
wc -c userdata.sh
```

```
    4340 userdata.sh
```

Tạo máy **ngay** sau khi tạo instance profile thường gặp lỗi này. Thử với `--dry-run` (AWS chỉ kiểm tra tham số và quyền, không tạo gì):

```bash
aws ec2 run-instances --image-id $AMI --instance-type t4g.micro --subnet-id $PUB_A --security-group-ids $SG \
  --iam-instance-profile Name=todo-api-ec2 --user-data file://userdata.sh --dry-run
```

```
aws: [ERROR]: An error occurred (InvalidParameterValue) when calling the RunInstances operation: Value (todo-api-ec2) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name
```

Instance profile **đã tồn tại**, nhưng IAM là dịch vụ toàn cầu, thay đổi cần vài giây để lan tới EC2 ở từng region. Đợi khoảng 10 giây rồi chạy thật:

```bash
I=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.micro \
  --subnet-id $PUB_A --security-group-ids $SG \
  --iam-instance-profile Name=todo-api-ec2 \
  --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=8,VolumeType=gp3,Encrypted=true}' \
  --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1 \
  --credit-specification CpuCredits=standard \
  --user-data file://userdata.sh \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-api},{Key=Project,Value=aws-lab}]" \
                       "ResourceType=volume,Tags=[{Key=Name,Value=todo-api-root},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)
aws ec2 wait instance-running --instance-ids $I
aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].{Id:InstanceId,Key:KeyName,Profile:IamInstanceProfile.Arn,PublicIp:PublicIpAddress,PrivateIp:PrivateIpAddress}"
```

```json
{
    "Id": "i-0030f5146dd4f458d",
    "Key": null,
    "Profile": "arn:aws:iam::111122223333:instance-profile/todo-api-ec2",
    "PublicIp": "13.229.x.x",
    "PrivateIp": "10.0.0.158"
}
```

So với Bài 12, lệnh có hai thay đổi:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--iam-instance-profile Name=...` | Gắn role cho máy. Trên console là ô *IAM instance profile* trong *Advanced details* (Bài 12, mục 4.6) | `todo-api-ec2` | Mỗi app một role riêng, chỉ đủ quyền app cần |
| Không có `--key-name` | Máy không có key SSH nào | Bỏ | Chỉ thêm khi có lý do thật sự cần SSH |

`"Key": null` xác nhận máy không có key. Dù có mở cổng 22 thì cũng không ai SSH vào được.

##### 4.3. Thử từ laptop

Đợi khoảng 30 giây cho user data chạy xong:

```bash
IP=$(aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
curl -s http://$IP:8000/health; echo
curl -s http://$IP:8000/api/info; echo
curl -s -X POST http://$IP:8000/api/todos -H 'Content-Type: application/json' -d '{"title":"Học EC2"}'; echo
curl -s -X POST http://$IP:8000/api/todos -H 'Content-Type: application/json' -d '{"title":"Viết user data"}'; echo
curl -s http://$IP:8000/api/todos; echo
nc -z -w 5 $IP 22; echo "exit=$?"
```

```
{"status": "ok"}
{"version": "v1", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}
{"id": 1, "title": "Học EC2", "created_at": 1796748814}
{"id": 2, "title": "Viết user data", "created_at": 1796748814}
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}]
exit=1
```

API chạy, ghi được dữ liệu. Cổng 22 không kết nối được (`exit=1`): Security Group chặn.

##### 4.4. Systems Manager đã thấy máy chưa

```bash
aws ssm describe-instance-information --filters Key=InstanceIds,Values=$I \
  --query "InstanceInformationList[0].{Id:InstanceId,Ping:PingStatus,Agent:AgentVersion,Platform:PlatformName,Version:PlatformVersion,Ip:IPAddress}"
```

```json
{
    "Id": "i-0030f5146dd4f458d",
    "Ping": "Online",
    "Agent": "3.3.5828.0",
    "Platform": "Amazon Linux",
    "Version": "2023",
    "Ip": "10.0.0.158"
}
```

`Online` nghĩa là agent đã dùng role để đăng ký và đang giữ kết nối. Lệnh trả `null` thì xem bảng ở mục 9.3.

#### 5. Vào máy bằng Session Manager

##### 5.1. Trên console

**EC2 → Instances → chọn `todo-api` → Connect → SSM Session Manager**:

![Tab SSM Session Manager được chọn. Khung SSM agent info: Ping status Online, Session Manager connection status Connected, SSM agent version 3.3.5828.0, IAM role todo-api-ec2, ghi chú Systems Manager default role not enabled (No SSM fallback). Nút Cancel, Connect assist, Connect]({{ site.baseurl }}/assets/images/post_236/console-02-ssm-agent-info.jpg)

Khung *SSM agent info* kiểm tra đủ ba điều kiện ở mục 2: agent `Online`, kết nối `Connected`, role `todo-api-ec2`. Bấm **Connect**, một tab mới mở ra với shell trong máy:

![Cửa sổ Session Manager trong trình duyệt, Instance ID i-0030f5146dd4f458d (todo-api), nút Terminate session. Shell sh-5.2 chạy whoami ra ssm-user, sudo systemctl status todo-api cho thấy loaded enabled, active (running), Main PID 1965 (python3), rồi curl localhost:8000/api/info ra version v2 và host ip-10-0-0-158]({{ site.baseurl }}/assets/images/post_236/console-03-session-terminal.jpg)

(Ảnh chụp sau mục 7, nên app đang ở `v2`.) Vài điểm cần biết:

- Bạn là **`ssm-user`**, không phải `ec2-user` hay root. Mặc định `ssm-user` được `sudo` không cần mật khẩu. Muốn hạn chế, sửa file `/etc/sudoers.d/ssm-agent-users` hoặc cấu hình *Run As* trong Session Manager → Preferences.
- Phiên **tự đóng sau 20 phút không gõ gì** (mặc định, đổi được trong Preferences).
- Mỗi phiên được ghi vào CloudTrail (ai, lúc nào, máy nào). Muốn ghi cả **nội dung** bạn gõ và màn hình, bật *S3 logging* hoặc *CloudWatch logging* trong Preferences. Lab này để mặc định.
- Nếu máy đã chạy mà chưa có role: **Actions → Security → Modify IAM role**, chọn role, **Update IAM role**. Không cần stop máy. Agent nhận role mới sau vài phút.

![Màn hình Modify IAM role: Instance ID i-0030f5146dd4f458d (todo-api), ô IAM role chọn todo-api-ec2, nút Create new IAM role, Cancel, Update IAM role]({{ site.baseurl }}/assets/images/post_236/console-04-modify-iam-role.jpg)

##### 5.2. Trên CLI

CLI cần thêm **Session Manager plugin** (một chương trình nhỏ lo phần kết nối). Trên macOS:

```bash
brew install --cask session-manager-plugin
```

Các hệ điều hành khác xem hướng dẫn "Install the Session Manager plugin for the AWS CLI" trong tài liệu AWS. Sau đó:

```bash
aws ssm start-session --target $I
```

Bạn có một shell giống hệt tab trình duyệt ở trên. Gõ `exit` để thoát.

Muốn chạy đúng một lệnh rồi thoát (tiện cho script), dùng document `AWS-StartNonInteractiveCommand`:

```bash
aws ssm start-session --target $I --document-name AWS-StartNonInteractiveCommand \
  --parameters '{"command":["whoami"]}'
aws ssm start-session --target $I --document-name AWS-StartNonInteractiveCommand \
  --parameters '{"command":["systemctl status todo-api --no-pager -n 3"]}'
```

```
Starting session with SessionId: user-v3yghz2u8ojra4npfd5ilxa8bq
ssm-user

Exiting session with sessionId: user-v3yghz2u8ojra4npfd5ilxa8bq.

Starting session with SessionId: user-xcopba3bqr9xvjk94e8ygrzjxq
● todo-api.service - todo API
     Loaded: loaded (/etc/systemd/system/todo-api.service; enabled; preset: disabled)
     Active: active (running) since Tue 2026-12-08 16:53:22 UTC; 1min 52s ago
   Main PID: 2092 (python3)
      Tasks: 1 (limit: 1076)
     Memory: 9.6M
        CPU: 105ms
     CGroup: /system.slice/todo-api.service
             └─2092 /usr/bin/python3 /opt/todo/app.py

Exiting session with sessionId: user-xcopba3bqr9xvjk94e8ygrzjxq.
```

`enabled` nghĩa là service sẽ chạy khi boot. `active (running)` là đang chạy. Cả app chỉ tốn 9,6 MB RAM. Session ID bắt đầu bằng tên người mở phiên, nên đọc log là biết ai.

##### 5.3. Port forwarding: gọi API mà không mở cổng

Giả sử cổng 8000 **không** mở trong Security Group (như máy private ở Bài 9). Bạn vẫn gọi được API từ laptop:

```bash
aws ssm start-session --target $I --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["8000"],"localPortNumber":["18000"]}'
```

```
Starting session with SessionId: user-345p62x5s7chf52x6rjl3zvr4y
Port 18000 opened for sessionId user-345p62x5s7chf52x6rjl3zvr4y.
Waiting for connections...

Connection accepted for session [user-345p62x5s7chf52x6rjl3zvr4y]
```

Lệnh này giữ terminal. Ở một terminal khác:

```bash
curl -s http://localhost:18000/api/info; echo
curl -s http://localhost:18000/api/todos; echo
```

```
{"version": "v1", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}]
```

Bấm Ctrl+C ở terminal đầu để đóng. Với app, request này đến từ `127.0.0.1` (agent gọi hộ trong máy), bạn sẽ thấy ở mục 6.2. Cách này rất hữu ích để mở trang quản trị, hay nối vào database private (document `AWS-StartPortForwardingSessionToRemoteHost`, Bài 28) mà không cần bastion.

#### 6. Run Command: chạy lệnh trên máy từ xa

Session Manager là cho **người**: mở shell, gõ, xem. Run Command là cho **việc lặp lại**: gửi một script tới một hoặc hàng trăm máy (chọn theo ID hoặc theo tag), chờ kết quả, không ai phải vào máy. Lệnh chạy bằng **root**.

##### 6.1. Trên console

**Systems Manager → Run Command → Run a command**, chọn document **`AWS-RunShellScript`**, điền lệnh. Ví dụ deploy phiên bản
 `v3`:

![Command parameters của AWS-RunShellScript, ô Commands có bốn dòng: sed -i đổi APP_VERSION thành v3 trong /etc/todo-api.env, systemctl restart todo-api, sleep 1, curl -s localhost:8000/api/info]({{ site.baseurl }}/assets/images/post_236/console-05-run-command-script.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Command document** | Loại việc. `AWS-RunShellScript` cho Linux, `AWS-RunPowerShellScript` cho Windows. Có hàng trăm document dựng sẵn (cài gói, patch, chạy Ansible) | `AWS-RunShellScript` | Tự viết document cho thao tác lặp lại của đội |
| **Commands** | Script, mỗi dòng một lệnh | Bốn dòng ở trên | |
| **Working directory** / **Execution timeout** | Thư mục chạy / giới hạn thời gian của script | Mặc định (3600 giây) | Script dài thì tăng |
| **Target selection** | Chọn máy theo **tag**, **chọn tay**, hoặc **resource group** | *Choose instances manually*, tích chọn `todo-api` | Production chọn theo tag, ví dụ `App=todo-api` |
| **Comment** | Ghi chú, hiện trong lịch sử lệnh | `deploy todo-api v3` | Luôn điền: đây là nhật ký thay đổi |
| **Rate control** | Chạy song song bao nhiêu máy, dừng khi bao nhiêu máy lỗi | Mặc định | Deploy cho nhiều máy: chạy từng ít một, dừng khi lỗi đầu tiên |
| **Output options** | Ghi output đầy đủ ra S3 hoặc CloudWatch Logs. Console chỉ giữ 24.000 ký tự đầu | **Bỏ chọn** S3 | Production nên bật để lưu vết |

Bấm **Run**. Vài giây sau:

![Trang Command ID 23c7a3f5-2e99-4ee1-91e4-27662b51677d: Command status Overall status Success, Detailed status Success, 1 target, 1 completed, 0 error. Targets and outputs: instance i-0030f5146dd4f458d, ip-10-0-0-158, Status Success, Start time Tue 08 Dec 2026 16:59:46 GMT]({{ site.baseurl }}/assets/images/post_236/console-06-run-command-status.jpg)

Bấm vào instance ID để xem output:

![Output on i-0030f5146dd4f458d: Step 1 aws:runShellScript, Status Success, Response code 0, Start 16:59:46, Finish 16:59:47. Khung Output hiển thị {"version": "v3", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}]({{ site.baseurl }}/assets/images/post_236/console-07-run-command-output.jpg)

Kiểm tra từ laptop:

```bash
curl -s http://$IP:8000/api/info; echo
```

```
{"version": "v3", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}
```

##### 6.2. Trên CLI

Run Command là **bất đồng bộ**: `send-command` trả về ngay một Command ID, bạn chờ rồi đọc kết quả. Gói ba bước vào một hàm để dùng cho phần còn lại của bài:

```bash
ssm_run() {
  local cid
  cid=$(aws ssm send-command --instance-ids "$I" --document-name AWS-RunShellScript \
    --parameters "$(python3 -c 'import json,sys; print(json.dumps({"commands": sys.argv[1:]}))' "$@")" \
    --query Command.CommandId --output text)
  aws ssm wait command-executed --command-id "$cid" --instance-id "$I"
  aws ssm get-command-invocation --command-id "$cid" --instance-id "$I" \
    --query StandardOutputContent --output text
}
```

(Đoạn Python chỉ để biến mỗi tham số thành một phần tử JSON, khỏi lo dấu nháy.) Xem user data đã cài những gì:

```bash
ssm_run 'whoami' 'ls -l /opt/todo /var/lib/todo /etc/todo-api.env' 'cat /etc/todo-api.env' 'ps -o user,pid,cmd -C python3'
```

```
root
-rw-r--r--. 1 root root 60 Dec  8 16:53 /etc/todo-api.env

/opt/todo:
total 4
-rw-r--r--. 1 root root 3273 Dec  8 16:53 app.py

/var/lib/todo:
total 4
-rw-r--r--. 1 todo todo 125 Dec  8 16:53 todos.json
PORT=8000
DATA_FILE=/var/lib/todo/todos.json
APP_VERSION=v1
USER         PID CMD
todo        2092 /usr/bin/python3 /opt/todo/app.py
```

Đúng như thiết kế ở mục 3.1: Run Command chạy bằng `root`; code thuộc root; dữ liệu thuộc `todo`; tiến trình Python chạy bằng `todo`.

Log của app nằm trong journal:

```bash
ssm_run 'journalctl -u todo-api --no-pager -n 6 -o short-iso'
```

```
2026-12-08T16:53:34+0000 ip-10-0-0-158.ap-southeast-1.compute.internal python3[2092]: 203.0.113.25 "POST /api/todos HTTP/1.1" 201 -
2026-12-08T16:53:34+0000 ip-10-0-0-158.ap-southeast-1.compute.internal python3[2092]: 203.0.113.25 "POST /api/todos HTTP/1.1" 201 -
2026-12-08T16:53:35+0000 ip-10-0-0-158.ap-southeast-1.compute.internal python3[2092]: 203.0.113.25 "GET /api/todos HTTP/1.1" 200 -
2026-12-08T16:55:23+0000 ip-10-0-0-158.ap-southeast-1.compute.internal python3[2092]: 127.0.0.1 "GET /health HTTP/1.1" 200 -
2026-12-08T16:55:23+0000 ip-10-0-0-158.ap-southeast-1.compute.internal python3[2092]: 127.0.0.1 "GET /api/info HTTP/1.1" 200 -
2026-12-08T16:55:23+0000 ip-10-0-0-158.ap-southeast-1.compute.internal python3[2092]: 127.0.0.1 "GET /api/todos HTTP/1.1" 200 -
```

Ba dòng đầu là `curl` từ laptop (IP public của bạn). Ba dòng sau là port forwarding ở mục 5.3, đến từ `127.0.0.1`.

##### 6.3. Role trong máy: credential tạm ở đâu

Bài 6 nói code trong EC2 lấy credential từ metadata. Giờ xem tận mắt. Metadata dùng IMDSv2 nên cần lấy token trước (Bài 12, mục 5.4). Lệnh Python cuối thay ba giá trị bí mật bằng `<an>` để không in ra:

```bash
ssm_run 'TOKEN=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")' \
  'curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/iam/security-credentials/; echo' \
  'curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/iam/security-credentials/todo-api-ec2 | python3 -c "import json,sys; d=json.load(sys.stdin); print({k:(v if k in (\"Code\",\"Type\",\"Expiration\",\"LastUpdated\") else \"<an>\") for k,v in d.items()})"' \
  'aws sts get-caller-identity --query Arn --output text'
```

```
todo-api-ec2
{'Code': 'Success', 'LastUpdated': '2026-12-08T16:53:53Z', 'Type': 'AWS-HMAC', 'AccessKeyId': '<an>', 'SecretAccessKey': '<an>', 'Token': '<an>', 'Expiration': '2026-12-08T23:28:10Z'}
arn:aws:sts::111122223333:assumed-role/todo-api-ec2/i-0030f5146dd4f458d
```

- Metadata trả về **bộ key tạm** (có `Token`), hết hạn sau khoảng 6 tiếng. EC2 tự làm mới trước khi hết hạn; SDK tự đọc lại. Bạn không phải làm gì.
- `aws` CLI trong máy **không cần cấu hình gì** mà vẫn biết mình là ai: `assumed-role/todo-api-ec2/<instance-id>`. Phần cuối là tên phiên, chính là ID của máy, nên CloudTrail cho biết **máy nào** gọi API.
- Đây cũng là lý do cần IMDSv2 (Bài 12): ai đọc được địa chỉ này là có quyền của role.

#### 7. Thử độ bền: kill app, deploy bản mới, reboot máy

##### 7.1. App bị kill

```bash
ssm_run 'systemctl show -p MainPID,NRestarts todo-api' \
  'kill -9 $(systemctl show -p MainPID --value todo-api)' \
  'sleep 3' \
  'systemctl show -p MainPID,NRestarts todo-api' \
  'journalctl -u todo-api --no-pager -n 4 -o cat'
```

```
MainPID=2092
NRestarts=0
MainPID=2370
NRestarts=1
todo-api.service: Scheduled restart job, restart counter is at 1.
Stopped todo-api.service - todo API.
Started todo-api.service - todo API.
todo API v1 listening on 0.0.0.0:8000, data file: /var/lib/todo/todos.json
```

`kill -9` giết tiến trình ngay lập tức, giống app crash. Hai giây sau (`RestartSec=2`) systemd chạy lại với PID mới `2370`, bộ đếm `NRestarts` tăng lên 1.

##### 7.2. Deploy phiên bản mới bằng Run Command

```bash
ssm_run 'sed -i "s/^APP_VERSION=.*/APP_VERSION=v2/" /etc/todo-api.env' 'systemctl restart todo-api' 'sleep 1' 'systemctl is-active todo-api'
curl -s http://$IP:8000/api/info; echo
```

```
active

{"version": "v2", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}
```

Đây là kiểu deploy **sửa tại chỗ** (mutable): giữ máy cũ, sửa file rồi restart service. Nhanh, nhưng có hai nhược điểm. Thứ nhất, máy dần khác với những gì user data mô tả: tạo máy mới từ user data sẽ ra `v1`. Thứ hai, có nhiều máy thì dễ có máy sửa, máy chưa. Mục 8 cho thấy cách ngược lại: **thay máy** (immutable). Các bài sau dùng AMI riêng (Bài 14), Auto Scaling (Bài 18) và container trên ECS (Bài 39) để deploy theo kiểu thay máy.

##### 7.3. Reboot máy

```bash
aws ec2 reboot-instances --instance-ids $I
date +%T
until curl -s -m 3 http://$IP:8000/health >/dev/null; do sleep 3; done; date +%T
curl -s http://$IP:8000/api/info; echo
curl -s http://$IP:8000/api/todos; echo
ssm_run 'uptime -s'
```

```
23:56:02
23:56:21
{"version": "v2", "host": "ip-10-0-0-158.ap-southeast-1.compute.internal"}
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}]
2026-12-08 16:56:16
```

19 giây sau lệnh reboot, API đã trả lời. `uptime -s` (giờ UTC) xác nhận máy vừa reboot. App lên lại **không nhờ user data** (user data không chạy lại) mà nhờ `systemctl enable`. Vẫn là `v2`, vẫn đủ hai todo: dữ liệu nằm trên ổ EBS nên reboot không làm mất. Reboot cũng **giữ IP public**, khác với stop rồi start lại máy.

#### 8. Làm bằng Terraform

Stack `infra/ec2-api` dùng lại `versions.tf`, `providers.tf`, `data.tf` của Bài 12 (đọc VPC, subnet, AMI), và file `userdata.sh.tftpl` ở mục 3.1.

<details markdown="1">
<summary><code>variables.tf</code>, <code>outputs.tf</code></summary>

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

variable "my_ip" {
  description = "IP public của laptop, dạng x.x.x.x/32"
  type        = string
}

variable "app_version" {
  description = "Giá trị APP_VERSION ghi vào /etc/todo-api.env"
  type        = string
  default     = "v1"
}
```

`outputs.tf`:

```hcl
output "instance_id" { value = aws_instance.api.id }
output "api_url" { value = "http://${aws_instance.api.public_ip}:8000" }
output "session_command" {
  value = "aws ssm start-session --target ${aws_instance.api.id}"
}
```
</details>

`iam.tf`:

```hcl
# Role cho EC2: chỉ dịch vụ EC2 được assume
data "aws_iam_policy_document" "ec2_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "todo-api-tf-ec2"
  assume_role_policy = data.aws_iam_policy_document.ec2_trust.json
}

# Đủ quyền để SSM Agent đăng ký và nhận lệnh (Session Manager, Run Command)
resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# EC2 không gắn role trực tiếp mà gắn qua instance profile
resource "aws_iam_instance_profile" "api" {
  name = "todo-api-tf-ec2"
  role = aws_iam_role.api.name
}
```

`main.tf`:

```hcl
resource "aws_security_group" "api" {
  name        = "todo-api-tf-sg"
  description = "todo API port 8000 from my IP, no SSH"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-api-tf-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "api" {
  security_group_id = aws_security_group.api.id
  description       = "todo API from my laptop"
  ip_protocol       = "tcp"
  from_port         = 8000
  to_port           = 8000
  cidr_ipv4         = var.my_ip
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.api.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_instance" "api" {
  ami                    = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type          = "t4g.micro"
  subnet_id              = data.aws_subnet.public_a.id
  vpc_security_group_ids = [aws_security_group.api.id]
  iam_instance_profile   = aws_iam_instance_profile.api.name
  # Không có key_name: không SSH, chỉ vào bằng Session Manager

  user_data = templatefile("${path.module}/userdata.sh.tftpl", {
    app_py      = file("${path.module}/../../api/app.py")
    app_version = var.app_version
  })
  # Đổi user data thì thay máy mới, vì user data chỉ chạy ở lần boot đầu
  user_data_replace_on_change = true

  root_block_device {
    volume_size = 8
    volume_type = "gp3"
    encrypted   = true
  }

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  tags        = { Name = "todo-api-tf" }
  volume_tags = { Name = "todo-api-tf-root" }
}
```

Những dòng mới so với Bài 12:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `iam_instance_profile` | Tên instance profile gắn vào máy. Terraform tự đợi profile tạo xong, nhưng không đợi IAM lan tới EC2; nếu gặp lỗi *Invalid IAM Instance Profile* thì `apply` lại | `aws_iam_instance_profile.api.name` | |
| `templatefile(file, vars)` | Đọc template, thay `${...}` bằng giá trị trong `vars` | `app_py` = nội dung `api/app.py`, `app_version` = biến | Template có chữ `${` mà không phải chỗ trống thì viết `$${` |
| `user_data_replace_on_change` | `true`: user data đổi thì **thay máy mới**. `false` (mặc định): chỉ cập nhật thuộc tính, máy cũ **không chạy lại** script mới | `true` | Để `false` nếu máy giữ dữ liệu quan trọng trên ổ gốc và bạn sẽ deploy bằng cách khác |

Không có `aws_key_pair` nào: stack không tạo key.

```bash
cd infra/ec2-api
terraform init
terraform plan -var my_ip=$(curl -s https://checkip.amazonaws.com)/32 -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Output của <code>plan</code> và <code>apply</code> (rút gọn)</summary>

```
  # aws_iam_instance_profile.api will be created
  # aws_iam_role.api will be created
  # aws_iam_role_policy_attachment.ssm_core will be created
  # aws_instance.api will be created
      + ami                                  = "ami-0ab7d9cfc30047a18"
      + iam_instance_profile                 = "todo-api-tf-ec2"
      + instance_type                        = "t4g.micro"
      + user_data                            = <<-EOT
            #!/bin/bash
            # User data: cài todo API thành một service systemd. Chạy một lần, bằng root.
            set -euo pipefail
            ...
        EOT
      + user_data_replace_on_change          = true
          + http_tokens                 = "required"
  # aws_security_group.api will be created
  # aws_vpc_security_group_egress_rule.all will be created
  # aws_vpc_security_group_ingress_rule.api will be created
Plan: 7 to add, 0 to change, 0 to destroy.
...
aws_iam_role.api: Creation complete after 2s [id=todo-api-tf-ec2]
aws_security_group.api: Creation complete after 2s [id=sg-073535ff8a6ee791d]
aws_iam_role_policy_attachment.ssm_core: Creation complete after 1s [id=todo-api-tf-ec2/arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore]
aws_iam_instance_profile.api: Creation complete after 7s [id=todo-api-tf-ec2]
aws_instance.api: Creation complete after 18s [id=i-063bb9e0da317d745]

Apply complete! Resources: 7 added, 0 changed, 0 destroyed.

Outputs:

api_url = "http://54.255.x.x:8000"
instance_id = "i-063bb9e0da317d745"
session_command = "aws ssm start-session --target i-063bb9e0da317d745"
```
</details>

`plan` in ra **toàn bộ user data đã điền**, gồm cả code của app. Vì vậy, lần nữa: không đặt bí mật vào user data, vì nó nằm cả trong output của `plan` lẫn trong state.

```bash
curl -s $(terraform output -raw api_url)/health; echo
curl -s $(terraform output -raw api_url)/api/info; echo
aws ssm describe-instance-information --filters Key=InstanceIds,Values=$(terraform output -raw instance_id) \
  --query 'InstanceInformationList[0].[PingStatus,PlatformName]' --output text
```

```
{"status": "ok"}
{"version": "v1", "host": "ip-10-0-0-198.ap-southeast-1.compute.internal"}
Online	Amazon Linux
```

Giờ thử deploy `v2` theo kiểu Terraform. Chỉ `plan`:

```bash
terraform plan -var my_ip=$(curl -s https://checkip.amazonaws.com)/32 -var app_version=v2
```

```
  # aws_instance.api must be replaced
-/+ resource "aws_instance" "api" {
      ~ user_data                            = <<-EOT # forces replacement
            ...
            cat > /etc/todo-api.env <<'ENV'
            PORT=8000
            DATA_FILE=/var/lib/todo/todos.json
          - APP_VERSION=v1
          + APP_VERSION=v2
            ENV
            ...
Plan: 1 to add, 0 to change, 1 to destroy.
```

Terraform chỉ đúng dòng thay đổi, và cho biết sẽ **thay máy** (`forces replacement`). Đây là cách deploy kiểu **immutable**: máy mới luôn khớp với code. Đổi lại, máy mới có ổ gốc mới, **`todos.json` trên máy cũ mất theo**. Bài 14 sẽ giải quyết bằng cách tách dữ liệu ra một ổ EBS riêng.

Dọn stack:

```bash
terraform destroy -var my_ip=0.0.0.0/32
```

```
Destroy complete! Resources: 7 destroyed.
```

#### 9. Kiểm tra: app và đường quản trị đã đúng chưa

Vẫn ba tầng như Bài 8 (mục 7). Bài này có hai thứ cần kiểm tra: **app** (chạy đúng và tự chạy lại khi bị dừng) và **đường quản trị** (vào được bằng SSM, không vào được bằng SSH).

##### 9.1. Đọc lại cấu hình

```bash
aws ec2 describe-instances --instance-ids $I \
  --query "Reservations[0].Instances[0].[KeyName,IamInstanceProfile.Arn,MetadataOptions.HttpTokens]" --output text
aws ec2 describe-security-groups --group-ids $SG \
  --query "SecurityGroups[0].IpPermissions[].[FromPort,ToPort,IpRanges[0].CidrIp]" --output text
aws iam list-attached-role-policies --role-name todo-api-ec2 --query "AttachedPolicies[].PolicyName" --output text
aws ec2 describe-iam-instance-profile-associations --filters Name=instance-id,Values=$I \
  --query "IamInstanceProfileAssociations[0].[State,IamInstanceProfile.Arn]" --output text
ssm_run 'systemctl is-enabled todo-api' 'systemctl is-active todo-api' 'cloud-init status' 'ls -ld /var/lib/todo'
```

```
None	arn:aws:iam::111122223333:instance-profile/todo-api-ec2	required
8000	8000	203.0.113.25/32
AmazonSSMManagedInstanceCore
associated	arn:aws:iam::111122223333:instance-profile/todo-api-ec2
enabled
active
status: done
drwxr-xr-x. 2 todo todo 24 Dec  8 16:53 /var/lib/todo
```

| Kiểm tra | Kết quả đúng | Nếu sai |
|---|---|---|
| Key pair | `None` | Có tên key: máy tạo nhầm với `--key-name` |
| Role | ARN `instance-profile/todo-api-ec2`, association `associated` | `None`: gắn bằng Modify IAM role |
| Policy của role | `AmazonSSMManagedInstanceCore` | Thiếu thì agent không đăng ký được |
| Rule vào của SG | Chỉ `8000`, chỉ IP của bạn | Thấy `22` hay `0.0.0.0/0`: xoá rule |
| Service | `enabled` và `active` | `disabled`: thiếu `enable`, máy reboot thì app không chạy lại |
| User data | `status: done` | `error`: đọc `/var/log/cloud-init-output.log` |
| Quyền thư mục dữ liệu | Chủ sở hữu `todo` | `root`: app không ghi được, POST lỗi 500 |
| Không có drift (Terraform) | `terraform plan -detailed-exitcode` ra mã `0` | Mã `2`: có người sửa tay trên console |

##### 9.2. Hỏi AWS

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Agent đang kết nối | `aws ssm describe-instance-information --filters Key=InstanceIds,Values=$I` | `PingStatus: Online`, `LastPingDateTime` vài phút gần đây |
| Ai đã vào máy | `aws ssm describe-sessions --state History` | Danh sách phiên, mỗi phiên có người mở, giờ bắt đầu, giờ kết thúc |
| Lệnh nào đã chạy | `aws ssm list-commands --instance-id $I` | Mỗi lệnh có comment, người gửi, trạng thái |
| Cổng 22 có đường từ Internet không | Reachability Analyzer (Bài 10, mục 8.2), đích là máy, cổng 22 | `NetworkPathFound: False`, chỉ ra Security Group chặn. Lab này không chạy, mỗi lần ~0,10 USD |

Lịch sử phiên của lab này (tên người dùng đã thay bằng `user`):

```bash
aws ssm describe-sessions --state History --max-results 5 \
  --query 'Sessions[].{Id:SessionId,Target:Target,Status:Status,Start:StartDate,End:EndDate,Doc:DocumentName}' --output table
```

```
|               Doc              |                End                |                Id                 |               Start               |   Status     |        Target         |
+--------------------------------+-----------------------------------+-----------------------------------+-----------------------------------+--------------+-----------------------+
|  None                          |  2026-12-08T23:57:07.567000+07:00 |  user-425o8krup4tksnbfsgx6p267u8 |  2026-12-08T23:56:49.928000+07:00 |  Terminated  |  i-0030f5146dd4f458d  |
|  AWS-StartPortForwardingSession|  2026-12-08T23:57:22.848000+07:00 |  user-345p62x5s7chf52x6rjl3zvr4y |  2026-12-08T23:55:22.083000+07:00 |  Terminated  |  i-0030f5146dd4f458d  |
|  AWS-StartNonInteractiveCommand|  2026-12-08T23:55:14.185000+07:00 |  user-xcopba3bqr9xvjk94e8ygrzjxq |  2026-12-08T23:55:13.120000+07:00 |  Terminated  |  i-0030f5146dd4f458d  |
|  AWS-StartNonInteractiveCommand|  2026-12-08T23:55:12.608000+07:00 |  user-v3yghz2u8ojra4npfd5ilxa8bq |  2026-12-08T23:55:11.452000+07:00 |  Terminated  |  i-0030f5146dd4f458d  |
|  AWS-StartNonInteractiveCommand|  2026-12-08T23:55:05.813000+07:00 |  user-o7fjvh3dnvke27kgdtx6pnt9uy |  2026-12-08T23:55:03.634000+07:00 |  Terminated  |  i-0030f5146dd4f458d  |
```

Dòng trên cùng (`Doc` là `None`) là phiên shell mở từ console ở mục 5.1. Với SSH, bạn không có bảng này.

##### 9.3. Thử thật

| Ở đâu | Lệnh | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| Laptop | `curl -m 5 http://$IP:8000/health` | `{"status": "ok"}` | Timeout: SG, route. Refused: app chưa chạy, xem `cloud-init status` và `systemctl status todo-api` |
| Laptop | `nc -z -w 5 $IP 22; echo $?` | `1` (không vào được) | `0`: cổng 22 đang mở ở đâu đó, xem lại SG |
| Laptop | `aws ssm start-session --target $I` | Có shell `ssm-user` | Báo thiếu plugin: cài Session Manager plugin. *TargetNotConnected*: xem dòng dưới |
| Laptop | `aws ssm describe-instance-information ...` | `Online` | `null` hoặc `ConnectionLost`: máy thiếu role, thiếu đường ra 443 (subnet private không NAT, không endpoint), hoặc agent chưa nhận role mới (đợi vài phút sau khi gắn) |
| Run Command | `kill -9` tiến trình (mục 7.1) | PID mới, `NRestarts` tăng | Không lên lại: thiếu `Restart=` |
| Laptop | `aws ec2 reboot-instances`, đợi, `curl` (mục 7.3) | API trả lời, dữ liệu còn | Không lên: service chưa `enable` |

#### Dọn tài nguyên

Bài 14 dùng tiếp máy `todo-api` để gắn ổ đĩa và tạo AMI, nên **giữ lại** máy và những thứ đi kèm.

| Tài nguyên | Cách dọn | Tốn tiền nếu quên? |
|---|---|---|
| Stack Terraform `infra/ec2-api` | Đã `terraform destroy` ở mục 8 | |
| EC2 `todo-api` | **Giữ** cho Bài 14. Nếu nghỉ lâu thì **stop máy** (chỉ còn trả tiền ổ 8 GiB, ~0,77 USD/tháng; IP public sẽ đổi) | Có, ~0,37 USD/ngày khi chạy (máy + IPv4 public) |
| Role và instance profile `todo-api-ec2`, SG `todo-api-sg` | Giữ cho Bài 14–15 | Không |
| SG `todo-ec2-sg`, key pair `todo-key` (Bài 12) | Giữ, dọn ở cuối Bài 15 | Không |

Nếu bạn dừng series ở đây, dọn hết:

```bash
aws ec2 terminate-instances --instance-ids $I --query "TerminatingInstances[].CurrentState.Name" --output text
aws ec2 wait instance-terminated --instance-ids $I
aws ec2 delete-security-group --group-id $SG
aws iam remove-role-from-instance-profile --instance-profile-name todo-api-ec2 --role-name todo-api-ec2
aws iam delete-instance-profile --instance-profile-name todo-api-ec2
aws iam detach-role-policy --role-name todo-api-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam delete-role --role-name todo-api-ec2
```

Phải đợi máy `terminated` hẳn mới xoá được SG (SG còn gắn vào card mạng của máy). Role phải gỡ khỏi instance profile và gỡ hết policy trước khi xoá.

#### Tóm tắt

- **User data cài, systemd chạy.** User data chạy một lần: tạo user, chép code, viết unit file, `enable --now`. systemd lo phần còn lại: chạy lúc boot, chạy lại khi crash, gom log vào journal.
- App chạy bằng **user riêng không phải root**, hệ thống file chỉ đọc (`ProtectSystem=strict`), chỉ ghi được thư mục dữ liệu.
- **Session Manager** thay SSH: không cổng vào, không file key, quyền vào máy là quyền IAM, mỗi phiên đều có ghi chép. Cần ba thứ: agent, đường ra 443, role có `AmazonSSMManagedInstanceCore`.
- **Port forwarding** qua Session Manager mở cổng trong máy về laptop, không cần sửa Security Group.
- **Run Command** chạy script bằng root trên một hoặc nhiều máy, chọn theo tag, có lịch sử.
- Code trong máy lấy **credential tạm** của role từ metadata, tự làm mới. Không bao giờ cần access key trong máy.
- Deploy **sửa tại chỗ** (Run Command) nhanh nhưng làm máy lệch khỏi mô tả. Deploy **thay máy** (Terraform `user_data_replace_on_change`) luôn khớp, nhưng mất dữ liệu trên ổ gốc.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Bỏ bastion host, không mở cổng 22, vẫn cần shell vào EC2" | **Session Manager** |
| "Ghi lại mọi lệnh admin gõ trên máy để kiểm toán" | Session Manager + **log phiên ra S3/CloudWatch Logs**, API ghi vào CloudTrail |
| "Máy trong subnet private không có NAT, không hiện trong Systems Manager" | **Interface VPC endpoint** `ssm`, `ssmmessages`, `ec2messages` (và role cho máy) |
| "Máy không hiện trong Systems Manager" (chung) | Thiếu **instance profile** có `AmazonSSMManagedInstanceCore`, hoặc agent không ra được 443 |
| "Ứng dụng trên EC2 cần đọc S3, không lưu access key" | **IAM role** gắn qua **instance profile** |
| "Chạy cùng một script trên hàng trăm máy theo tag, không đăng nhập" | **Run Command** |
| "Vá hệ điều hành định kỳ cho cả đội máy" | **Patch Manager** (cũng thuộc Systems Manager) |
| "Truy cập database private từ laptop mà không mở cổng" | Session Manager **port forwarding** tới remote host |
| "Script cài đặt khi máy khởi động lần đầu" | **User data** (chạy một lần; muốn chạy mỗi lần boot thì dùng service của hệ điều hành) |
| "Gắn role cho máy đang chạy" | Được, **không cần stop máy** (Modify IAM role / `associate-iam-instance-profile`) |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty có 30 máy EC2 Linux trong subnet private, quản trị qua một bastion host mở cổng 22. Đội bảo mật yêu cầu bỏ bastion, không mở cổng vào nào, và lưu lại toàn bộ nội dung phiên làm việc của admin. Giải pháp ít công vận hành nhất?

- A. Chuyển bastion sang subnet private và dùng VPN.
- B. Dùng Session Manager, gắn role có `AmazonSSMManagedInstanceCore` cho các máy, bật log phiên ra S3.
- C. Dùng EC2 Instance Connect và giữ cổng 22 mở cho dải IP của dịch vụ.
- D. Cài agent ghi log bàn phím lên từng máy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Session Manager không cần cổng vào, quyền vào máy là IAM, và ghi được nội dung phiên ra S3 hoặc CloudWatch Logs. A vẫn còn bastion. C vẫn mở cổng 22. D tự làm, nhiều công và không thay được bastion.
</details>

**Câu 2.** Các máy EC2 trong subnet private không có NAT Gateway. Máy đã gắn role có `AmazonSSMManagedInstanceCore`, SSM Agent đang chạy, nhưng không hiện trong Fleet Manager. Cần làm gì?

- A. Mở cổng 22 trong Security Group.
- B. Tạo interface VPC endpoint cho `ssm`, `ssmmessages` và `ec2messages`.
- C. Tạo gateway endpoint cho S3.
- D. Gắn Elastic IP cho từng máy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Agent phải gọi ra được endpoint của Systems Manager qua HTTPS. Không có NAT thì cần ba interface endpoint (Bài 9). A không liên quan, SSM không dùng cổng 22. C chỉ cho S3. D vô tác dụng trong subnet private (không có route ra Internet Gateway).
</details>

**Câu 3.** Ứng dụng chạy trên EC2 cần ghi file vào một bucket S3. Cách cấp quyền an toàn nhất?

- A. Tạo IAM user, đặt access key vào biến môi trường trong user data.
- B. Tạo IAM role với policy ghi vào bucket đó, gắn vào máy qua instance profile.
- C. Đặt bucket policy cho phép mọi principal ghi.
- D. Lưu access key trong file `~/.aws/credentials` trên máy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Role cho credential tạm, tự làm mới, không có bí mật lâu dài nào trong máy. A và D để key dài hạn trong máy (user data còn đọc được từ metadata). C mở bucket cho cả thế giới.
</details>

**Câu 4.** Một kỹ sư cần đổi một dòng cấu hình và restart service trên 200 máy EC2 có tag `App=billing`, không muốn đăng nhập vào từng máy, và muốn dừng ngay nếu 5 máy đầu lỗi. Dùng gì?

- A. Session Manager, mở 200 phiên.
- B. Run Command với target theo tag `App=billing` và rate control (error threshold).
- C. Sửa user data của 200 máy rồi reboot.
- D. EC2 Instance Connect.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Run Command chọn máy theo tag, chạy song song có kiểm soát, dừng khi số máy lỗi vượt ngưỡng. A và D là từng phiên thủ công. C không có tác dụng vì user data không chạy lại khi reboot máy.
</details>

**Câu 5.** Kỹ sư dừng một máy EC2, sửa user data để thêm lệnh cài một agent mới, rồi start lại máy. Agent không được cài. Vì sao?

- A. Phải terminate máy thì user data mới được sửa.
- B. Mặc định user data chỉ chạy ở lần khởi động đầu tiên của máy.
- C. User data chỉ chạy được trên máy có IP public.
- D. Máy thiếu role nên user data không tải được.

<details markdown="1">
<summary>Đáp án</summary>

**B.** cloud-init chạy user data một lần cho mỗi máy. Muốn áp dụng: chạy lệnh qua Run Command, hoặc tạo máy mới (cách Terraform `user_data_replace_on_change` làm). A sai vì user data sửa được khi máy đang stop. C, D không liên quan.
</details>

Todo API đã chạy như một service thật, nhưng dữ liệu `todos.json` vẫn nằm trên ổ gốc: thay máy là mất. Bài tiếp theo tách dữ liệu sang **ổ EBS riêng**, tăng dung lượng khi máy đang chạy, chụp **snapshot**, đóng gói máy thành **AMI** riêng, và thử **EFS** để hai máy dùng chung một thư mục.
