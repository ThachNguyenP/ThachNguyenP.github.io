---
layout: post
title:  "247. AWS cho backend developer (Bài 5: IAM Role – cấp quyền cho dịch vụ mà không cần mật khẩu)."
date:   2026-11-30 06:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 5
---
[Bài trước]({{ site.baseurl }}/aws-iam-can-ban/) viết được policy tối thiểu cho script backup và gắn nó cho một IAM user. Nhưng user cần access key để chạy, tức là quay lại đúng vấn đề key nằm trên máy. Bài này giải quyết bằng **IAM role**, thứ mà gần như mọi thứ trên AWS xoay quanh: EC2, Lambda, ECS, CI/CD, truy cập chéo tài khoản, và cả user Identity Center bạn đang dùng.

> **Trong bài này**
> - Bạn sẽ làm được: phân biệt trust policy và permission policy, tạo role cho script backup, assume role bằng CLI, chạy script bằng credential tạm, cấu hình profile CLI tự assume role.
> - Lab: 30 phút. Chi phí: 0 (IAM miễn phí, vài KB trên S3 rồi xoá).
> - Đề thi: SAA-C03 D1 (role, truy cập chéo tài khoản, credential tạm), DVA-C03 D2 (role cho ứng dụng, STS, <mark>iam:PassRole</mark>), CLF-C02 D2.

#### Là gì và giải quyết vấn đề gì

Trên VPS, khi ứng dụng cần truy cập một dịch vụ khác, tôi thường nhét khóa vào file cấu hình hoặc biến môi trường. Trên AWS cách đúng là **không đưa khóa cho ứng dụng**. Thay vào đó ta gắn cho tài nguyên (task ECS, hàm Lambda, máy EC2) một <mark>IAM role</mark>: một "danh tính" có quyền nhất định mà không có mật khẩu hay khóa cố định. Ai được phép thì **assume** (đội) role đó để nhận credential tạm, tự hết hạn. Khi code chạy trên AWS, SDK tự lấy và tự làm mới credential này (nguồn số 3 và 4 trong credential provider chain ở [bài 3]({{ site.baseurl }}/aws-cli-sdk/)), code không phải biết.

![Principal gọi STS AssumeRole, STS kiểm tra trust policy, trả credential tạm, dùng credential gọi service và được kiểm tra bằng permission policy]({{ site.baseurl }}/assets/images/post_247/assume-role.svg)

#### Khái niệm cần nhớ

- <mark>Trust policy</mark>: trả lời câu hỏi "**ai** được phép assume role này". Đây là một resource-based policy gắn vào role, nên có trường <mark>Principal</mark>. Ví dụ: dịch vụ EC2, dịch vụ Lambda, một tài khoản khác, hoặc một OIDC provider như GitHub.
- <mark>Permission policy</mark>: trả lời "role này **được làm gì**", chính là identity-based policy ở bài 4, gắn vào role thay vì user.
- <mark>STS</mark> (Security Token Service): dịch vụ cấp credential tạm. <mark>AssumeRole</mark> là API chính; credential gồm <mark>AccessKeyId</mark>, <mark>SecretAccessKey</mark>, <mark>SessionToken</mark> và thời điểm hết hạn.
- <mark>Instance profile</mark>: lớp bọc để gắn role vào máy EC2. Tạo role cho EC2 trên console thì instance profile cùng tên được tạo kèm.
- <mark>Service-linked role</mark>: role do chính dịch vụ AWS tạo và quản lý cho nó (ví dụ cho Auto Scaling, ECS), bạn thường không sửa.

Trust policy của ba trường hợp hay gặp nhất chỉ khác nhau ở <mark>Principal</mark>:

```
{"Effect": "Allow", "Principal": {"Service": "ec2.amazonaws.com"}, "Action": "sts:AssumeRole"}
{"Effect": "Allow", "Principal": {"Service": "lambda.amazonaws.com"}, "Action": "sts:AssumeRole"}
{"Effect": "Allow", "Principal": {"AWS": "arn:aws:iam::444455556666:root"}, "Action": "sts:AssumeRole"}
```

Dòng đầu cho EC2 (bài 8), dòng hai cho Lambda (bài 27), dòng ba cho phép tài khoản <mark>444455556666</mark> assume, tức là truy cập chéo tài khoản. Với ECS task là <mark>ecs-tasks.amazonaws.com</mark> (bài 25); với GitHub Actions là một OIDC provider và action <mark>sts:AssumeRoleWithWebIdentity</mark> (bài 39).

Phân biệt với <mark>IAM user</mark>:

| | IAM user | IAM role |
|---|---|---|
| Credential | Mật khẩu, access key dài hạn | Credential tạm, tự hết hạn |
| Dành cho | Người (hoặc hệ thống cũ) | Dịch vụ, ứng dụng, người dùng qua Identity Center, CI/CD, tài khoản khác |
| Rủi ro | Khóa bị lộ, quên xoay | Thấp hơn nhiều: lộ thì credential cũng hết hạn sau ít phút đến vài giờ |

#### Khi nào dùng, khi nào không

**Dùng** gần như mọi lúc: task ECS cần đọc S3, Lambda cần ghi DynamoDB, EC2 cần lấy tham số cấu hình, truy cập chéo giữa các tài khoản AWS, pipeline CI/CD. Nguyên tắc: có thể dùng role thì đừng dùng access key.

**Hạn chế** tạo IAM user với khóa dài hạn; chỉ dùng khi bắt buộc, ví dụ hệ thống bên ngoài không hỗ trợ cách nào khác, và khi đó phải giới hạn quyền thật chặt.

#### Lab: role cho script backup

Ta dựng lại tình huống thật: script <mark>backup_todos.py</mark> của bài 3 chạy bằng một role chỉ có đúng quyền backup. Ở đây người assume role là chính bạn (qua profile <mark>admin</mark>), để chạy được trên laptop. Ở bài 8, đúng role này đổi trust policy sang EC2 và script chạy trên server mà không cần lệnh assume nào.

**Bước 1: chuẩn bị bucket và policy**

```bash
export AWS_PROFILE=admin
mkdir -p ~/aws-lab/role && cd ~/aws-lab/role
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"
aws s3 mb s3://$BUCKET --region ap-southeast-1
aws s3api put-bucket-tagging --bucket $BUCKET --tagging 'TagSet=[{Key=Project,Value=aws-lab}]'
cp ~/aws-lab/iam/todo-backup-policy.json .
grep -c "$ACCOUNT_ID" todo-backup-policy.json
```

Lệnh cuối in số dòng có account ID thật (khác 0). Nếu chưa làm bài 4, tạo lại file theo bài 4 rồi chạy <mark>sed -i.bak "s/111122223333/$ACCOUNT_ID/g" todo-backup-policy.json</mark>.

**Bước 2: trust policy**

Cho phép các principal trong chính tài khoản của bạn assume role:

```bash
cat > trust-policy.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {"AWS": "arn:aws:iam::$ACCOUNT_ID:root"},
      "Action": "sts:AssumeRole"
    }
  ]
}
EOF
```

<mark>arn:aws:iam::ACCOUNT_ID:root</mark> ở đây **không** có nghĩa là root user. Nó nghĩa là "tài khoản này": role tin tài khoản, và tài khoản tự quyết định danh tính nào của mình được phép gọi <mark>sts:AssumeRole</mark> (qua identity-based policy). Profile <mark>admin</mark> có <mark>AdministratorAccess</mark> nên được.

**Bước 3: tạo role và gắn quyền**

```bash
aws iam create-role --role-name todo-backup-role \
  --assume-role-policy-document file://trust-policy.json \
  --max-session-duration 3600 \
  --tags Key=Project,Value=aws-lab \
  --query Role.Arn --output text

aws iam put-role-policy --role-name todo-backup-role \
  --policy-name todo-backup --policy-document file://todo-backup-policy.json
```

```
arn:aws:iam::111122223333:role/todo-backup-role
```

Bài 4 dùng customer managed policy; ở đây dùng **inline policy** (<mark>put-role-policy</mark>) cho thấy kiểu còn lại: quyền này chỉ dành cho đúng role này, xoá role là quyền đi theo.

**Bước 4: assume role bằng tay**

```bash
ROLE_ARN=arn:aws:iam::$ACCOUNT_ID:role/todo-backup-role
aws sts assume-role --role-arn $ROLE_ARN --role-session-name thach-test \
  --duration-seconds 900 \
  --query "Credentials.[AccessKeyId,Expiration]" --output text
```

```
ASIAXXXXXXXXXXXXXXXX	2026-12-07T07:11:43+00:00
```

Access key của credential tạm bắt đầu bằng <mark>ASIA</mark> (key dài hạn của IAM user bắt đầu bằng <mark>AKIA</mark>), và hết hạn sau 15 phút như ta yêu cầu. Giờ lấy cả bộ ba giá trị vào biến môi trường cho một shell con, để không lẫn với phiên chính:

```bash
read AK SK ST <<< "$(aws sts assume-role --role-arn $ROLE_ARN --role-session-name thach-test \
  --query "Credentials.[AccessKeyId,SecretAccessKey,SessionToken]" --output text)"

env -u AWS_PROFILE AWS_ACCESS_KEY_ID=$AK AWS_SECRET_ACCESS_KEY=$SK AWS_SESSION_TOKEN=$ST \
  aws sts get-caller-identity --query Arn --output text
```

```
arn:aws:sts::111122223333:assumed-role/todo-backup-role/thach-test
```

**Bước 5: chạy script backup bằng role**

Dùng lại file <mark>backup_todos.py</mark> của bài 3 (copy vào thư mục này cùng <mark>todos.json</mark>, hoặc chạy từ <mark>~/todo</mark> với virtualenv đã cài boto3):

```bash
cd ~/todo && . .venv/bin/activate
env -u AWS_PROFILE AWS_ACCESS_KEY_ID=$AK AWS_SECRET_ACCESS_KEY=$SK AWS_SESSION_TOKEN=$ST \
  AWS_DEFAULT_REGION=ap-southeast-1 BACKUP_BUCKET=$BUCKET python backup_todos.py
```

```
Đã backup todos.json lên s3://todo-backup-111122223333-ap-southeast-1/backups/todos-20261207-071000.json
```

Thử một việc role **không** được làm, xoá file backup:

```bash
env -u AWS_PROFILE AWS_ACCESS_KEY_ID=$AK AWS_SECRET_ACCESS_KEY=$SK AWS_SESSION_TOKEN=$ST \
  aws s3 rm s3://$BUCKET/backups/ --recursive
```

Lệnh báo <mark>delete failed</mark> với lỗi <mark>AccessDenied</mark> khi gọi <mark>DeleteObject</mark>: statement <mark>NeverDelete</mark> đã chặn. Thông báo AccessDenied của AWS thường ghi principal nào (ở đây là <mark>assumed-role/todo-backup-role/thach-test</mark>), action nào bị từ chối, và với nhiều service còn cho biết loại policy đã chặn. Đọc kỹ nó trước khi đoán.

**Bước 6: để CLI tự assume role**

Copy ba biến môi trường mỗi lần thì mệt. CLI và SDK làm được việc này nếu khai báo một profile trỏ tới role. Thêm vào cuối <mark>~/.aws/config</mark>:

```ini
[profile todo-backup]
role_arn = arn:aws:iam::111122223333:role/todo-backup-role
source_profile = admin
role_session_name = thach-cli
region = ap-southeast-1
```

(thay <mark>111122223333</mark> bằng account ID của bạn). <mark>source_profile</mark> là profile dùng để gọi AssumeRole, ở đây là profile SSO của bài 3. Thử:

```bash
aws sts get-caller-identity --profile todo-backup --query Arn --output text
AWS_PROFILE=todo-backup BACKUP_BUCKET=$BUCKET python backup_todos.py list
```

```
arn:aws:sts::111122223333:assumed-role/todo-backup-role/thach-cli
...danh sách file trong backups/...
```

CLI tự gọi AssumeRole, cache credential tạm và làm mới khi hết hạn. Đây cũng là cách người ta làm việc với nhiều tài khoản AWS (dev, staging, prod): một profile cho mỗi role ở mỗi tài khoản.

#### Dọn tài nguyên

Dùng lại profile <mark>admin</mark>:

```bash
export AWS_PROFILE=admin
aws s3 rm s3://$BUCKET --recursive
aws s3 rb s3://$BUCKET
aws iam delete-role-policy --role-name todo-backup-role --policy-name todo-backup
aws iam delete-role --role-name todo-backup-role
aws iam get-role --role-name todo-backup-role 2>&1 | grep -q NoSuchEntity && echo "Role đã xoá"
```

Role phải xoá hết inline policy (và gỡ managed policy, instance profile nếu có) trước, nếu không <mark>delete-role</mark> báo <mark>DeleteConflict</mark>. Xoá luôn phần <mark>[profile todo-backup]</mark> trong <mark>~/.aws/config</mark>, hoặc giữ lại nếu sẽ làm bài 8 ngay.

#### Lưu ý khi làm thật

- **Quyền tối thiểu**: tránh gắn quyền "mọi hành động trên mọi tài nguyên". Bắt đầu hẹp, thiếu quyền thì báo lỗi rõ ràng, rồi bổ sung từng bước.
- Với ECS, nhớ hai role khác nhau: một cho ECS kéo image và đẩy log (execution role), một cho code của bạn (task role). Gắn nhầm là lỗi kinh điển, bài 25 nói kỹ.
- **Trust policy quá rộng** (cho phép mọi tài khoản, hoặc <mark>"Principal": "*"</mark>) là lỗ hổng nghiêm trọng; luôn chỉ rõ đối tượng được tin. Khi cho bên thứ ba (một SaaS) assume role vào tài khoản của bạn, bắt buộc thêm điều kiện <mark>sts:ExternalId</mark> để chống lỗi "confused deputy".
- **<mark>iam:PassRole</mark>**: để gắn một role vào EC2, Lambda hay ECS, người thao tác cần quyền <mark>iam:PassRole</mark> trên role đó. Thiếu quyền này là lỗi hay gặp khi developer tự deploy, và là chốt chặn để không ai "mượn" role mạnh hơn quyền của mình.
- Thay đổi policy có thể mất vài giây để có hiệu lực; credential tạm đã cấp vẫn dùng tới khi hết hạn. Lỡ để lộ, dùng chức năng **Revoke active sessions** của role trên console.
- Thời hạn phiên mặc định 1 giờ, đặt được từ 1 đến 12 giờ qua <mark>MaxSessionDuration</mark>. Assume tiếp một role khác từ credential của role (role chaining) thì tối đa 1 giờ.
- Dùng IAM Access Analyzer và thông tin "last accessed" để tìm quyền thừa, thay vì đoán.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Ứng dụng trên EC2 cần quyền gọi S3, DynamoDB | IAM role gắn qua instance profile |
| Lambda cần ghi DynamoDB | Execution role của Lambda |
| User ở tài khoản A cần thao tác tài nguyên ở tài khoản B | Role ở B có trust policy tin A, user ở A gọi <mark>sts:AssumeRole</mark> |
| Cho bên thứ ba truy cập tài khoản của bạn an toàn | Role cross-account + <mark>sts:ExternalId</mark> |
| Developer bị lỗi khi gắn role cho Lambda hoặc EC2 | Thiếu <mark>iam:PassRole</mark> |
| Đăng nhập bằng danh tính bên ngoài (OIDC, SAML) để lấy credential AWS | <mark>AssumeRoleWithWebIdentity</mark>, <mark>AssumeRoleWithSAML</mark>; với người dùng app di động thì Cognito |
| Credential tạm, tự hết hạn | STS |
| Role lỡ bị lộ credential | Revoke active sessions (thêm Deny theo thời điểm cấp token) |

#### Câu hỏi ôn tập

**1.** Ứng dụng chạy trên EC2 cần đọc một bảng DynamoDB. Cách nào an toàn và ít công vận hành nhất?

- A. Tạo IAM user, lưu access key trong file <mark>.env</mark> trên máy
- B. Tạo IAM role có quyền đọc bảng, gắn vào instance qua instance profile
- C. Lưu access key trong user data của EC2
- D. Dùng access key của root

<details markdown="1">
<summary>Đáp án</summary>

**B.** SDK lấy credential tạm từ metadata của máy, tự làm mới. A và C để key dài hạn trên máy (user data còn đọc được bởi ai có quyền xem cấu hình instance).
</details>

**2.** Công ty có tài khoản Dev và Prod. Developer ở Dev thỉnh thoảng cần xem log ở Prod. Giải pháp nào theo best practice?

- A. Tạo IAM user cho từng developer trong tài khoản Prod
- B. Tạo role ở Prod chỉ có quyền đọc log, trust policy tin tài khoản Dev; developer assume role khi cần
- C. Chia sẻ access key của một user ở Prod cho cả team
- D. Copy log từ Prod sang Dev mỗi giờ

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đây là mẫu truy cập chéo tài khoản chuẩn: không nhân bản user, credential tạm, quyền hẹp, CloudTrail ghi lại ai assume lúc nào.
</details>

**3.** Một công ty SaaS giám sát chi phí cần truy cập tài khoản AWS của khách hàng. Khách hàng tạo role cho SaaS đó assume. Thêm gì để tránh bên khác lợi dụng SaaS đó truy cập vào tài khoản của khách hàng (confused deputy)?

- A. Điều kiện <mark>sts:ExternalId</mark> trong trust policy
- B. MFA cho role
- C. Permissions boundary
- D. Đặt <mark>MaxSessionDuration</mark> thấp

<details markdown="1">
<summary>Đáp án</summary>

**A.** ExternalId là giá trị bí mật riêng cho mỗi khách hàng, SaaS phải gửi kèm khi assume. Kẻ khác dùng SaaS đó sẽ không có ExternalId của bạn.
</details>

**4.** Developer có quyền <mark>lambda:CreateFunction</mark> nhưng khi tạo hàm và chọn một execution role có sẵn thì bị AccessDenied. Thiếu quyền gì?

- A. <mark>sts:AssumeRole</mark>
- B. <mark>iam:PassRole</mark> trên role đó
- C. <mark>iam:CreateRole</mark>
- D. <mark>lambda:InvokeFunction</mark>

<details markdown="1">
<summary>Đáp án</summary>

**B.** Gắn role cho một service là "trao" role cho nó, cần <mark>iam:PassRole</mark>. Developer không tự assume role (A) và không tạo role mới (C).
</details>

#### Tóm tắt

- <mark>IAM role</mark> là danh tính không có khóa cố định; ai được phép thì assume để nhận credential tạm từ STS.
- Trust policy (ai assume, có Principal) và permission policy (được làm gì) là hai phần tách bạch.
- Code không đổi khi chuyển từ laptop sang EC2, Lambda, ECS: SDK tự lấy credential của role.
- Nhớ <mark>iam:PassRole</mark>, <mark>sts:ExternalId</mark> cho bên thứ ba, và xoá policy trước khi xoá role.
- Bài tiếp theo mở Phần 1: VPC, mạng riêng mà EC2, RDS, ECS của bạn sẽ chạy bên trong.
