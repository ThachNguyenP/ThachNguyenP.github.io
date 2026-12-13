---
layout: post
title:  "229. AWS cho backend developer (Bài 6: IAM phần 2: role, STS và credential tạm thời)."
date:   2026-11-30 08:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM, STS, Security, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 6
---
Hãy tưởng tượng bạn đã đưa todo API lên một máy EC2, và nó cần đọc file từ S3. Cách đầu tiên ai cũng nghĩ tới: tạo một IAM user, tạo access key, dán vào file `.env` trên máy. Chạy được. Nhưng giờ có một cặp key **dài hạn** nằm trên đĩa: ai đọc được ổ đĩa, ai xem được log, ai lỡ commit file `.env`, người đó có quyền của API mãi mãi, tới khi bạn phát hiện và xoá key.

AWS có cách tốt hơn: **IAM role**. Máy EC2 "đội" role vào, nhận về credential **tạm thời** do AWS tự cấp và tự làm mới. Trên máy không có key nào để lộ. Đây là cách mọi ứng dụng chạy trên AWS nên nhận quyền: EC2, ECS, Lambda, GitHub Actions... Và thật ra bạn đã dùng role từ Bài 2: khi đăng nhập qua access portal, bạn nhận credential của role `AWSReservedSSO_ClaudeLab_...`.

> **Trong bài này**
> - Bạn sẽ làm được: tạo role cho EC2 (kèm instance profile) và role cho người dùng; đọc trust policy; gọi `sts assume-role` và dùng credential tạm thời bằng CLI, profile và boto3; viết role bằng Terraform.
> - Lab: 45–60 phút. Chi phí: 0 đồng. Ta tạo role cho EC2 nhưng chưa tạo máy EC2 nào (Bài 12).
> - Đề thi SAA-C03: D1, một trong những chủ đề hỏi nhiều nhất: "ứng dụng trên EC2/Lambda cần truy cập X, cách an toàn nhất?" gần như luôn là role.

> **Thuật ngữ trong bài**
> - **Role**: một identity không có mật khẩu hay access key cố định. Ai được phép thì "đội" (assume) nó để nhận credential tạm thời.
> - **Trust policy**: policy nói **ai** được assume role. Mỗi role có đúng một trust policy.
> - **Permissions policy**: policy nói role được **làm gì**. Giống hệt policy của user ở Bài 5.
> - **STS** (Security Token Service): service cấp credential tạm thời. API chính là `AssumeRole`.
> - **Session**: một lần assume role. Có tên (session name) và thời hạn.
> - **Instance profile**: "cái hộp" chứa một role, để gắn vào máy EC2.

#### 1. Role là gì, nhìn từ góc VPS

Trên Linux, bạn không chạy web server bằng user `root`. Bạn tạo user `www-data`, cho nó đúng quyền cần, rồi `systemd` khởi động process với user đó. Không ai đăng nhập bằng `www-data`; nó chỉ là "danh tính" để process mang theo.

Role giống `www-data` ở chỗ đó: nó là danh tính để **mang vào**, không phải để đăng nhập. Khác ở chỗ ai mang được nó thì được quy định rõ, và giấy tờ của nó tự hết hạn.

| | IAM user | IAM role |
|---|---|---|
| Credential | Mật khẩu console, access key **dài hạn** | Credential **tạm thời** (15 phút tới 12 giờ), cấp mỗi lần assume |
| Ai dùng | Đúng một người hoặc một chương trình | Bất kỳ ai trust policy cho phép: service AWS, user, role khác, tài khoản khác, người đăng nhập qua SSO |
| Access key bắt đầu bằng | `AKIA...` | `ASIA...`, luôn đi kèm **session token** |
| Lộ credential thì | Dùng được tới khi bị xoá | Dùng được tới khi hết hạn (thường 1 giờ) |
| Dùng cho | Hệ thống cũ, phần mềm ngoài AWS không hỗ trợ role | **Mọi thứ còn lại** |

#### 2. Hai policy của một role

Một role luôn có hai mặt:

- **Trust policy** trả lời: *ai được assume role này?*
- **Permissions policy** trả lời: *assume rồi thì được làm gì?*

![Sơ đồ: IAM role todo-api-ec2 gồm trust policy (Principal ec2.amazonaws.com, Action sts:AssumeRole) và permissions policy (AmazonS3ReadOnlyAccess). Luồng: 1 máy EC2 gắn instance profile, 2 AWS STS kiểm tra trust policy và cấp credential tạm thời, 3 instance metadata 169.254.169.254 giữ và tự làm mới credential, 4 boto3 trong todo API tự tìm credential và gọi S3, code không chứa key nào]({{ site.baseurl }}/assets/images/post_229/role-flow.svg)

Permissions policy viết giống hệt Bài 5: managed hoặc inline, `Effect`, `Action`, `Resource`, `Condition`. Phần mới là trust policy. Đây là trust policy cho phép máy EC2 dùng role:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "ec2.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }
  ]
}
```

Trust policy là một **resource-based policy**: nó gắn vào tài nguyên (role) chứ không gắn vào người gọi, nên nó **có** trường `Principal`, thứ mà policy ở Bài 5 không có.

| Trường | Trong trust policy nghĩa là | Giá trị hay gặp |
|---|---|---|
| `Principal` | **Ai** được assume | Xem bảng dưới |
| `Action` | Assume bằng cách nào | `sts:AssumeRole` (thường), `sts:AssumeRoleWithWebIdentity` (OIDC: GitHub Actions, Kubernetes, Cognito), `sts:AssumeRoleWithSAML` (SAML của công ty), `sts:TagSession` (cho phép gắn tag vào session) |
| `Condition` | Điều kiện thêm | `sts:ExternalId` (bên thứ ba), `aws:MultiFactorAuthPresent` (bắt MFA), `aws:SourceAccount` / `aws:SourceArn` (giới hạn service nào, tài khoản nào) |

Các kiểu `Principal`:

| Viết | Nghĩa là |
|---|---|
| `"Service": "ec2.amazonaws.com"` | Service EC2 được assume, để cấp cho các máy gắn role này. Tương tự: `lambda.amazonaws.com`, `ecs-tasks.amazonaws.com` |
| `"AWS": "arn:aws:iam::111122223333:root"` | **Tài khoản** 111122223333 tin role này. Mọi identity trong tài khoản đó **mà policy của chính nó cho phép** `sts:AssumeRole` đều assume được. Chữ `root` ở đây nghĩa là "cả tài khoản", **không phải** root user |
| `"AWS": "arn:aws:iam::111122223333:role/ci-deployer"` | Chỉ đúng role đó. Chặt hơn |
| `"AWS": "arn:aws:iam::111122223333:user/binh"` | Chỉ đúng IAM user đó |
| `"Federated": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com"` | Người hoặc máy đăng nhập qua một identity provider ngoài (Bài 49) |

Để assume được một role, **cả hai phía phải đồng ý**: trust policy của role cho phép bạn, **và** (khi trust policy ghi cả tài khoản) policy của bạn cho phép `sts:AssumeRole` lên role đó. Lab sẽ cho thấy: tài khoản admin cũng không assume được role chỉ tin EC2.

#### 3. STS và credential tạm thời

**STS** là service đứng giữa: nhận yêu cầu assume, kiểm tra trust policy, rồi trả về một bộ credential tạm thời gồm ba phần: `AccessKeyId` (`ASIA...`), `SecretAccessKey` và `SessionToken`. Thiếu session token thì hai phần kia vô dụng.

Tham số của `AssumeRole`:

| Tham số | Nghĩa là gì | Giá trị trong lab | Khi nào cần để ý |
|---|---|---|---|
| `RoleArn` | Role muốn assume | `arn:aws:iam::111122223333:role/todo-s3-reader` | |
| `RoleSessionName` | Tên của phiên này. Hiện trong ARN của phiên và trong CloudTrail | `binh-debug` | **Luôn đặt có nghĩa**, ví dụ tên người hoặc tên job. Nhiều người cùng dùng một role thì đây là cách biết ai đã làm gì |
| `DurationSeconds` | Phiên sống bao lâu | 900 (15 phút) | Từ 900 tới **Maximum session duration** của role (mặc định 1 giờ, tối đa 12 giờ). Assume role từ một phiên role khác (*role chaining*) thì tối đa **1 giờ** |
| `ExternalId` | Một chuỗi bí mật bên thứ ba phải gửi kèm | | Khi cho công ty khác (công cụ giám sát, đối tác) assume role vào tài khoản bạn |
| `SerialNumber`, `TokenCode` | Thiết bị MFA và mã 6 số | | Khi trust policy yêu cầu MFA |
| `Policy`, `PolicyArns` | **Session policy**: thu hẹp thêm quyền cho riêng phiên này | | Quyền của phiên = giao của permissions policy và session policy. Không bao giờ mở rộng thêm |
| `Tags`, `SourceIdentity` | Gắn tag, danh tính gốc vào phiên | | Phân quyền theo tag (ABAC), truy vết trong CloudTrail |

Các API khác của STS bạn sẽ gặp:

| API | Dùng khi |
|---|---|
| `GetCallerIdentity` | "Tôi là ai?" Không cần quyền gì, không bao giờ bị từ chối |
| `AssumeRole` | User hoặc role assume một role khác, cùng hoặc khác tài khoản |
| `AssumeRoleWithWebIdentity` | Đổi token OIDC (GitHub Actions, Kubernetes service account, Cognito) lấy credential của role |
| `AssumeRoleWithSAML` | Đổi SAML assertion của hệ thống đăng nhập công ty lấy credential |
| `GetSessionToken` | IAM user lấy credential tạm thời, thường để kèm MFA |

#### 4. Role cho các service AWS

| Service | Tên gọi | Principal trong trust policy | Ghi chú |
|---|---|---|---|
| EC2 | **Instance profile** chứa role | `ec2.amazonaws.com` | Máy đọc credential từ instance metadata (Bài 12) |
| Lambda | **Execution role** | `lambda.amazonaws.com` | Bắt buộc khi tạo function (Bài 41) |
| ECS | **Task role** (quyền của app) và **task execution role** (quyền kéo image, ghi log) | `ecs-tasks.amazonaws.com` | Hai role khác nhau, đề thi hay hỏi (Bài 39) |
| Nhiều service | **Service role**: service dùng để làm việc thay bạn | Tuỳ service | Bạn tạo và quản lý |
| Nhiều service | **Service-linked role**: `AWSServiceRoleFor...` | Tuỳ service | AWS tự tạo khi bạn bật service, quyền do AWS định nghĩa, bạn không sửa được |

**Instance profile** là chỗ hay gây nhầm. EC2 không gắn role trực tiếp; nó gắn một instance profile, và instance profile chứa đúng một role. Khi tạo role cho EC2 bằng **console**, console tự tạo instance profile cùng tên. Bằng **CLI** hay **Terraform**, bạn phải tự tạo. Lab sẽ cho thấy cả hai.

#### 5. Lab bằng console: role cho EC2 và role cho người

Mở **IAM → Roles**. Tài khoản lab đã có sẵn vài role:

![Danh sách Roles 11 mục: AWSReservedSSO_ClaudeLab_... với Trusted entities là Identity Provider; các AWSServiceRoleFor... (AmazonElasticFileSystem, AutoScaling, ECS, ElasticLoadBalancing, Organizations, RDS, ResourceExplorer, SSO) với Trusted entities là AWS Service (Service-Linked Role)]({{ site.baseurl }}/assets/images/post_229/console-01-roles-list.jpg)

- `AWSReservedSSO_ClaudeLab_...`: role mà IAM Identity Center tạo từ permission set `ClaudeLab`. Bạn đang dùng nó.
- `AWSServiceRoleFor...`: service-linked role, AWS tạo khi các service đó được dùng lần đầu. Đừng xoá.

##### 5.1. Role cho EC2: `todo-api-ec2`

**Create role**. Bước 1, **Select trusted entity**:

![Select trusted entity: năm loại AWS service, AWS account, Web identity, SAML 2.0 federation, Custom trust policy]({{ site.baseurl }}/assets/images/post_229/console-02-trusted-entity-types.jpg)

| Trusted entity type | Tạo ra trust policy với | Dùng khi |
|---|---|---|
| **AWS service** | `"Service": "<service>.amazonaws.com"` | Role cho EC2, Lambda, ECS... |
| **AWS account** | `"AWS": "arn:aws:iam::<account>:root"` | Cho người hoặc role trong tài khoản này hay tài khoản khác assume |
| **Web identity** | `"Federated": <OIDC provider>`, action `AssumeRoleWithWebIdentity` | GitHub Actions, Cognito, Google, Kubernetes |
| **SAML 2.0 federation** | `"Federated": <SAML provider>`, action `AssumeRoleWithSAML` | Đăng nhập bằng hệ thống công ty (Active Directory, Okta...) |
| **Custom trust policy** | JSON bạn tự viết | Khi cần điều kiện đặc biệt |

Chọn **AWS service**, phần **Use case** chọn service **EC2**, use case **EC2**:

![Use case cho EC2: EC2 (cho máy EC2 gọi AWS service thay bạn), EC2 Role for AWS Systems Manager, EC2 Spot Fleet Role, EC2 - Spot Fleet Auto Scaling, EC2 - Spot Instances...]({{ site.baseurl }}/assets/images/post_229/console-03-ec2-use-case.jpg)

Các use case khác cũng tạo role cho EC2, chỉ khác là console gợi ý sẵn policy. *EC2 Role for AWS Systems Manager* gắn sẵn `AmazonSSMManagedInstanceCore` để quản lý máy không cần SSH (Bài 13). Next.

Bước 2, **Add permissions**:

![Add permissions: chọn Use existing policy (gắn managed policy) hoặc Create inline policy; tìm AmazonS3ReadOnly, tick AmazonS3ReadOnlyAccess loại AWS managed; mục Set permissions boundary - optional]({{ site.baseurl }}/assets/images/post_229/console-04-add-permissions.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Use existing policy** | Gắn managed policy (AWS hoặc của bạn) | Chọn, tìm và tích chọn `AmazonS3ReadOnlyAccess` | |
| **Create inline policy** | Viết policy riêng cho role này | | Quyền gắn chặt với role, không dùng lại ở đâu |
| **Set permissions boundary** | Mức trần quyền cho role (Bài 7) | Để trống | Khi cho người khác tự tạo role mà không vượt quyền bạn cho phép |

`AmazonS3ReadOnlyAccess` cho đọc **mọi** bucket. Lab dùng nó cho nhanh; ứng dụng thật nên dùng policy hẹp như `TodoAttachmentsAccess` ở Bài 5. Next.

Bước 3, **Name, review, and create**:

![Role details: Role name todo-api-ec2, Description Todo API on EC2 - read S3; ghi chú giới hạn ký tự]({{ site.baseurl }}/assets/images/post_229/console-05-role-details.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Role name** | Tên duy nhất trong tài khoản, tối đa 64 ký tự. Không đổi được | `todo-api-ec2` | Đặt theo app + nơi chạy |
| **Description** | Mô tả, sửa được sau | `Todo API on EC2 - read S3` | Ô này cho phép nhiều ký tự hơn description của policy |
| **Trust policy** (Step 1) | JSON console sinh từ lựa chọn ở bước 1 | Giữ nguyên | Bấm **Edit** để thêm điều kiện |
| **Permissions** (Step 2) | Policy đã chọn | `AmazonS3ReadOnlyAccess` | |
| **Tags** (Step 3) | Nhãn | `Project` = `aws-lab` | Luôn gắn |

Phần trust policy console đã sinh:

![Trust policy: Effect Allow, Action sts:AssumeRole, Principal Service ec2.amazonaws.com]({{ site.baseurl }}/assets/images/post_229/console-06-trust-policy-ec2.jpg)

Gắn tag, **Create role**. Mở role vừa tạo:

![Trang role todo-api-ec2: Summary có ARN của role, Instance profile ARN, Maximum session duration 1 hour, Sign-in duration 1 hour; các tab Permissions, Trust relationships, Tags, Last Accessed, Revoke sessions]({{ site.baseurl }}/assets/images/post_229/console-07-role-summary.jpg)

Để ý ô **Instance profile ARN**: console đã tự tạo instance profile `todo-api-ec2`. Khi đưa todo API lên EC2 ở Bài 13, bạn sẽ chọn tên này ở ô *IAM instance profile*.

Các tab trên trang role:

| Tab | Cho biết |
|---|---|
| **Permissions** | Permissions policy và permissions boundary |
| **Trust relationships** | Trust policy, sửa bằng **Edit trust policy** |
| **Last Accessed** | Service nào role từng gọi, lần cuối khi nào. Dùng để gỡ quyền thừa |
| **Revoke sessions** | Huỷ mọi phiên đang hoạt động. Dùng khi nghi credential của role bị lộ: AWS gắn một policy từ chối mọi phiên được cấp trước thời điểm bấm nút |

Bấm **Edit** ở Summary để xem các thời hạn:

![Edit description and session duration: Role description; Maximum session duration 1 hour; Sign-in duration Custom duration 1 hours, cho phép 1 tới 2160 giờ]({{ site.baseurl }}/assets/images/post_229/console-08-session-duration.jpg)

| Tham số | Nghĩa là gì | Giá trị | Khi nào nên đổi |
|---|---|---|---|
| **Maximum session duration** | Một phiên assume role sống tối đa bao lâu. Chọn 1, 2, 4, 8, 12 giờ hoặc tự nhập | 1 giờ (mặc định) | Tăng khi có job chạy lâu hơn 1 giờ mà không tự làm mới credential. Không áp dụng cho role chaining (luôn tối đa 1 giờ) |
| **Sign-in duration** | Theo mô tả của console: bạn được giữ đăng nhập bao lâu qua AWS Sign-In khi dùng role này, với các client hỗ trợ như AWS CLI. Từ 1 tới 2.160 giờ | 1 giờ | Để mặc định trong series |

Bấm **Cancel**, không đổi gì.

##### 5.2. Role cho người: `todo-s3-reader`

Role không chỉ cho máy. Một cách dùng phổ biến: developer bình thường có quyền hẹp, khi cần làm việc nhạy cảm thì assume một role có quyền phù hợp, trong thời gian ngắn, và CloudTrail ghi lại tên phiên.

**Create role** → **AWS account**:

![An AWS account: chọn This account (số tài khoản đã che) hoặc Another AWS account; Options: Require external ID (best practice khi bên thứ ba assume role), Require MFA]({{ site.baseurl }}/assets/images/post_229/console-09-aws-account-entity.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **This account** | Identity trong chính tài khoản này assume được | Chọn | |
| **Another AWS account** | Nhập ID tài khoản khác | | Truy cập chéo tài khoản: dev sang prod, công ty mẹ sang công ty con |
| **Require external ID** | Thêm điều kiện `sts:ExternalId` | Không | Bên thứ ba (SaaS giám sát, đối tác) assume role vào tài khoản bạn. Chống lỗi *confused deputy*: bên thứ ba bị lừa dùng quyền của bạn cho khách hàng khác |
| **Require MFA** | Thêm điều kiện `aws:MultiFactorAuthPresent` | Không | Role có quyền mạnh, như admin production |

Next, gắn `AmazonS3ReadOnlyAccess`, đặt tên `todo-s3-reader`. Trust policy console sinh ra:

![Trust policy của todo-s3-reader: Effect Allow, Action sts:AssumeRole, Principal AWS là số tài khoản (đã che), Condition rỗng]({{ site.baseurl }}/assets/images/post_229/console-10-trust-policy-account.jpg)

Console ghi `"AWS": "111122223333"`; khi lưu, IAM tự chuẩn hoá thành `arn:aws:iam::111122223333:root` như ta sẽ thấy ở CLI. **Create role**.

#### 6. Dùng role bằng CLI: assume, đổi profile, boto3

Hai role vừa tạo bằng console giờ dùng để thực hành. Đầu tiên, bạn đang là ai:

```bash
export AWS_PROFILE=admin
aws sts get-caller-identity
```
```
{
    "UserId": "AROA53BZ5SBPVCSHSLG63:thach",
    "Account": "111122223333",
    "Arn": "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_b2809c975e8f9722/thach"
}
```

`assumed-role/<tên role>/<tên phiên>`: bạn đang trong một phiên của role SSO. `AROA...` là ID của role, sau dấu `:` là tên phiên.

Xem trust policy đã lưu:

```bash
aws iam get-role --role-name todo-s3-reader --query Role.AssumeRolePolicyDocument
```
```
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Principal": {
                "AWS": "arn:aws:iam::111122223333:root"
            },
            "Action": "sts:AssumeRole",
            "Condition": {}
        }
    ]
}
```

Và instance profile console đã tự tạo cho `todo-api-ec2`:

```bash
aws iam list-instance-profiles-for-role --role-name todo-api-ec2 \
  --query 'InstanceProfiles[].[InstanceProfileName,Arn]' --output text
```
```
todo-api-ec2	arn:aws:iam::111122223333:instance-profile/todo-api-ec2
```

##### 6.1. Assume role bằng tay

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
aws sts assume-role \
  --role-arn arn:aws:iam::${ACCOUNT_ID}:role/todo-s3-reader \
  --role-session-name binh-debug \
  --duration-seconds 900
```
```
{
    "Credentials": {
        "AccessKeyId": "ASIAXXXXXXXXEXAMPLE",
        "SecretAccessKey": "wJalr...(bí mật, rút gọn)",
        "SessionToken": "IQoJb3JpZ2luX2Vj...(rất dài, rút gọn)",
        "Expiration": "2026-12-08T01:57:36+00:00"
    },
    "AssumedRoleUser": {
        "AssumedRoleId": "AROA53BZ5SBPZJITP5D5V:binh-debug",
        "Arn": "arn:aws:sts::111122223333:assumed-role/todo-s3-reader/binh-debug"
    },
    "PackedPolicySize": 18,
    "SessionTokenUtilization": 18,
    "SessionTokenSize": 748
}
```

`Expiration` là đúng 15 phút sau. Để dùng bộ credential này, đặt ba biến môi trường. Theo credential chain (Bài 3), biến môi trường đứng trước profile:

```bash
eval $(aws sts assume-role \
  --role-arn arn:aws:iam::${ACCOUNT_ID}:role/todo-s3-reader --role-session-name binh-debug \
  --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text \
  | awk '{print "export AWS_ACCESS_KEY_ID="$1" AWS_SECRET_ACCESS_KEY="$2" AWS_SESSION_TOKEN="$3}')

aws sts get-caller-identity
aws s3 ls
aws iam list-users
```
```
{
    "UserId": "AROA53BZ5SBPZJITP5D5V:binh-debug",
    "Account": "111122223333",
    "Arn": "arn:aws:sts::111122223333:assumed-role/todo-s3-reader/binh-debug"
}

aws: [ERROR]: An error occurred (AccessDenied) when calling the ListUsers operation: User: arn:aws:sts::111122223333:assumed-role/todo-s3-reader/binh-debug is not authorized to perform: iam:ListUsers on resource: arn:aws:iam::111122223333:user/ because no identity-based policy allows the iam:ListUsers action. Go to https://us-east-1.console.aws.amazon.com/iam/home?region=us-east-1#/authorization-details/... for complete details, ...
```

- `aws s3 ls` chạy được (tài khoản lab chưa có bucket nên không in gì).
- `aws iam list-users` bị từ chối. Thông báo lỗi nói rõ: **ai** (`assumed-role/todo-s3-reader/binh-debug`), **làm gì** (`iam:ListUsers`), **vì sao** (`no identity-based policy allows`). Thông báo còn kèm một link tới console để xem chi tiết lý do. Đọc kỹ lỗi `AccessDenied` là kỹ năng tiết kiệm nhiều giờ debug nhất.

Bạn đang là admin, nhưng sau khi assume role, bạn **chỉ** còn quyền của role. Quyền không cộng dồn. Thoát ra:

```bash
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
```

**Trust policy quyết định ai vào được.** Thử assume `todo-api-ec2`, role chỉ tin EC2:

```bash
aws sts assume-role --role-arn arn:aws:iam::${ACCOUNT_ID}:role/todo-api-ec2 --role-session-name test
```
```
aws: [ERROR]: An error occurred (AccessDenied) when calling the AssumeRole operation: User: arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_b2809c975e8f9722/thach is not authorized to perform: sts:AssumeRole on resource: arn:aws:iam::111122223333:role/todo-api-ec2
```

Bạn có `AdministratorAccess`, policy của bạn cho phép `sts:AssumeRole` lên mọi role. Nhưng trust policy của `todo-api-ec2` chỉ ghi `ec2.amazonaws.com`, nên vẫn bị từ chối. Cả hai phía phải đồng ý.

**Role chaining tối đa 1 giờ.** Bạn đang ở trong phiên của role SSO; assume thêm một role nữa là *role chaining*. Kể cả khi tăng Maximum session duration của `todo-s3-reader` lên 4 giờ:

```bash
aws iam update-role --role-name todo-s3-reader --max-session-duration 14400
aws sts assume-role --role-arn arn:aws:iam::${ACCOUNT_ID}:role/todo-s3-reader \
  --role-session-name binh-debug --duration-seconds 3601
```
```
aws: [ERROR]: An error occurred (ValidationError) when calling the AssumeRole operation: The requested DurationSeconds exceeds the 1 hour session limit for roles assumed by role chaining.
```

`--duration-seconds 3600` thì chạy được.

##### 6.2. Để CLI tự assume: profile có `role_arn`

Gõ `assume-role` rồi `export` mỗi lần là phiền. Thêm vào `~/.aws/config`:

```ini
[profile todo-reader]
role_arn = arn:aws:iam::111122223333:role/todo-s3-reader
source_profile = admin
role_session_name = thach-reader
duration_seconds = 900
```

| Khoá | Nghĩa là gì |
|---|---|
| `role_arn` | Role cần assume |
| `source_profile` | Dùng credential của profile nào để gọi `AssumeRole`. Ở đây là profile SSO `admin` |
| `role_session_name` | Tên phiên. Không ghi thì CLI tự sinh một tên số |
| `duration_seconds` | Thời hạn phiên |
| `mfa_serial` | (Tuỳ chọn) ARN thiết bị MFA, CLI sẽ hỏi mã |
| `external_id` | (Tuỳ chọn) Khi trust policy yêu cầu |

```bash
aws sts get-caller-identity --profile todo-reader
aws iam list-roles --profile todo-reader
```
```
{
    "UserId": "AROA53BZ5SBPZJITP5D5V:thach-reader",
    "Account": "111122223333",
    "Arn": "arn:aws:sts::111122223333:assumed-role/todo-s3-reader/thach-reader"
}

aws: [ERROR]: An error occurred (AccessDenied) when calling the ListRoles operation: User: arn:aws:sts::111122223333:assumed-role/todo-s3-reader/thach-reader is not authorized to perform: iam:ListRoles ... because no identity-based policy allows the iam:ListRoles action. ...
```

CLI tự gọi `AssumeRole`, lưu credential vào cache trong `~/.aws/cli/cache/`, và tự assume lại khi hết hạn.

##### 6.3. Trong code Python

`whoami_role.py`:

```python
import boto3

# Cách 1: dùng profile có role_arn, boto3 tự gọi AssumeRole và tự làm mới
session = boto3.Session(profile_name="todo-reader")
print("profile:", session.client("sts").get_caller_identity()["Arn"])

# Cách 2: tự gọi STS AssumeRole trong code
base = boto3.Session(profile_name="admin")
account = base.client("sts").get_caller_identity()["Account"]
resp = base.client("sts").assume_role(
    RoleArn=f"arn:aws:iam::{account}:role/todo-s3-reader",
    RoleSessionName="todo-api-script",
    DurationSeconds=900,
)
c = resp["Credentials"]
s3 = boto3.client(
    "s3",
    aws_access_key_id=c["AccessKeyId"],
    aws_secret_access_key=c["SecretAccessKey"],
    aws_session_token=c["SessionToken"],
)
print("assume_role:", resp["AssumedRoleUser"]["Arn"], "hết hạn", c["Expiration"])
print("số bucket:", len(s3.list_buckets()["Buckets"]))
```
```
profile: arn:aws:sts::111122223333:assumed-role/todo-s3-reader/thach-reader
assume_role: arn:aws:sts::111122223333:assumed-role/todo-s3-reader/todo-api-script hết hạn 2026-12-08 01:58:18+00:00
số bucket: 0
```

Cách 2 dùng khi code cần quyền của **một role khác** với role đang chạy, ví dụ một service đọc dữ liệu từ tài khoản của khách hàng. Credential lấy theo cách 2 **không tự làm mới**: hết 15 phút là phải gọi lại.

Còn trên EC2 thì sao? **Không cần cả hai cách**. Code chỉ viết `boto3.client("s3")`. boto3 đi hết credential chain, tới bước cuối là instance metadata, lấy credential của role trong instance profile, và tự làm mới. Code chạy trên laptop (dùng profile SSO) và trên EC2 (dùng role) **giống hệt nhau**. Bài 12 sẽ chứng minh.

##### 6.4. Tạo role cho EC2 bằng CLI, và dọn

Xoá hai role tạo bằng console. Thử xoá `todo-api-ec2` theo cách "tự nhiên":

```bash
aws iam detach-role-policy --role-name todo-s3-reader --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess
aws iam delete-role --role-name todo-s3-reader

aws iam detach-role-policy --role-name todo-api-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess
aws iam delete-role --role-name todo-api-ec2
```
```
aws: [ERROR]: An error occurred (DeleteConflict) when calling the DeleteRole operation: Cannot delete entity, must remove roles from instance profile first.
```

Instance profile console tự tạo vẫn giữ role. Gỡ ra trước:

```bash
aws iam remove-role-from-instance-profile --instance-profile-name todo-api-ec2 --role-name todo-api-ec2
aws iam delete-instance-profile --instance-profile-name todo-api-ec2
aws iam delete-role --role-name todo-api-ec2
```

Giờ tạo lại bằng CLI. Lưu trust policy ở mục 2 thành `ec2-trust.json`:

```bash
aws iam create-role --role-name todo-api-ec2 \
  --description "Todo API on EC2 - read S3" \
  --assume-role-policy-document file://ec2-trust.json \
  --max-session-duration 3600 \
  --tags Key=Project,Value=aws-lab
aws iam attach-role-policy --role-name todo-api-ec2 \
  --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess

aws iam list-instance-profiles-for-role --role-name todo-api-ec2 --query 'InstanceProfiles[].InstanceProfileName'
```
```
[]
```

CLI **không** tự tạo instance profile. Tự làm:

```bash
aws iam create-instance-profile --instance-profile-name todo-api-ec2 --tags Key=Project,Value=aws-lab
aws iam add-role-to-instance-profile --instance-profile-name todo-api-ec2 --role-name todo-api-ec2
aws iam get-instance-profile --instance-profile-name todo-api-ec2 \
  --query 'InstanceProfile.[InstanceProfileName,Roles[0].RoleName]' --output text
```
```
todo-api-ec2	todo-api-ec2
```

<details markdown="1">
<summary>Output đầy đủ của create-role và create-instance-profile</summary>

```
$ aws iam create-role ...
{
    "Role": {
        "Path": "/",
        "RoleName": "todo-api-ec2",
        "RoleId": "AROA53BZ5SBP7HJSBXGF6",
        "Arn": "arn:aws:iam::111122223333:role/todo-api-ec2",
        "CreateDate": "2026-12-08T01:43:50+00:00",
        "AssumeRolePolicyDocument": {
            "Version": "2012-10-17",
            "Statement": [
                {
                    "Effect": "Allow",
                    "Principal": {
                        "Service": "ec2.amazonaws.com"
                    },
                    "Action": "sts:AssumeRole"
                }
            ]
        },
        "Tags": [
            {
                "Key": "Project",
                "Value": "aws-lab"
            }
        ]
    }
}

$ aws iam create-instance-profile ...
{
    "InstanceProfile": {
        "Path": "/",
        "InstanceProfileName": "todo-api-ec2",
        "InstanceProfileId": "AIPA53BZ5SBPV54YHQDFW",
        "Arn": "arn:aws:iam::111122223333:instance-profile/todo-api-ec2",
        "CreateDate": "2026-12-08T01:43:53+00:00",
        "Roles": [],
        "Tags": [
            {
                "Key": "Project",
                "Value": "aws-lab"
            }
        ]
    }
}
```

Instance profile có ID riêng, tiền tố `AIPA`.
</details>

Dọn bằng đúng thứ tự: gỡ role khỏi instance profile, xoá instance profile, gỡ policy, xoá role.

```bash
aws iam remove-role-from-instance-profile --instance-profile-name todo-api-ec2 --role-name todo-api-ec2
aws iam delete-instance-profile --instance-profile-name todo-api-ec2
aws iam detach-role-policy --role-name todo-api-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess
aws iam delete-role --role-name todo-api-ec2
```

#### 7. Lab bằng Terraform

Thư mục `~/aws-todo/infra/06-iam-roles`, chép `versions.tf` và `providers.tf` như Bài 5. `variables.tf` chỉ cần `region` và `aws_profile`.

Lần này role đọc S3 cho người sẽ chặt hơn bản console: thay vì tin **cả tài khoản**, nó chỉ tin **đúng role SSO** bạn đang dùng.

`main.tf`:

```hcl
data "aws_caller_identity" "me" {}

# Từ ARN "assumed-role/..." của phiên hiện tại, lấy ra ARN của role gốc
# (ở đây là role AWSReservedSSO_ClaudeLab_... mà Identity Center tạo).
data "aws_iam_session_context" "me" {
  arn = data.aws_caller_identity.me.arn
}

# ---------- Role 1: cho máy EC2 chạy todo API ----------
data "aws_iam_policy_document" "ec2_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "todo_api_ec2" {
  name                 = "todo-api-ec2"
  description          = "Todo API on EC2 - read S3"
  assume_role_policy   = data.aws_iam_policy_document.ec2_trust.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "todo_api_ec2_s3" {
  role       = aws_iam_role.todo_api_ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess"
}

# EC2 không gắn role trực tiếp, mà gắn instance profile chứa role.
resource "aws_iam_instance_profile" "todo_api_ec2" {
  name = "todo-api-ec2"
  role = aws_iam_role.todo_api_ec2.name
}

# ---------- Role 2: cho người (chính bạn) "đội" vào để debug ----------
data "aws_iam_policy_document" "reader_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = [data.aws_iam_session_context.me.issuer_arn]
    }
  }
}

resource "aws_iam_role" "todo_s3_reader" {
  name                 = "todo-s3-reader"
  assume_role_policy   = data.aws_iam_policy_document.reader_trust.json
  max_session_duration = 3600
}

# Inline policy: chỉ thuộc về role này.
resource "aws_iam_role_policy" "todo_s3_reader" {
  name = "list-buckets-only"
  role = aws_iam_role.todo_s3_reader.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["s3:ListAllMyBuckets", "s3:GetBucketLocation"]
      Resource = "*"
    }]
  })
}
```

`outputs.tf`:

```hcl
output "ec2_role_arn" {
  value = aws_iam_role.todo_api_ec2.arn
}

output "instance_profile_name" {
  value = aws_iam_instance_profile.todo_api_ec2.name
}

output "reader_role_arn" {
  value = aws_iam_role.todo_s3_reader.arn
}

output "trusted_principal" {
  value = data.aws_iam_session_context.me.issuer_arn
}
```

| Khối | Là gì | Ghi chú |
|---|---|---|
| `aws_iam_role` | Role. `assume_role_policy` là **trust policy** | Tên tham số dễ nhầm: đây không phải permissions policy |
| `principals { type, identifiers }` | Khối `Principal` trong data source policy document | `type` là `Service`, `AWS` hoặc `Federated` |
| `aws_iam_role_policy_attachment` | Gắn managed policy vào role | Như group ở Bài 5 |
| `aws_iam_role_policy` | **Inline policy** của role | Xoá role là xoá theo |
| `aws_iam_instance_profile` | Instance profile chứa role | Phải tự khai báo, khác với console |
| `data "aws_iam_session_context"` | Từ ARN `assumed-role/...` của phiên, tìm ra ARN của role gốc (`issuer_arn`) | Để trust policy ghi đúng role SSO, không cần chép tay chuỗi ngẫu nhiên `b2809c97...` |

```bash
terraform init
terraform plan -out=tfplan
```

<details markdown="1">
<summary>Output của terraform plan (rút gọn phần trust policy)</summary>

```
data.aws_caller_identity.me: Reading...
data.aws_iam_policy_document.ec2_trust: Reading...
data.aws_iam_policy_document.ec2_trust: Read complete after 0s [id=2851119427]
data.aws_caller_identity.me: Read complete after 0s [id=111122223333]
data.aws_iam_session_context.me: Reading...
data.aws_iam_session_context.me: Read complete after 1s [id=arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_b2809c975e8f9722/thach]
data.aws_iam_policy_document.reader_trust: Reading...
data.aws_iam_policy_document.reader_trust: Read complete after 0s [id=2389648600]

Terraform will perform the following actions:

  # aws_iam_instance_profile.todo_api_ec2 will be created
  + resource "aws_iam_instance_profile" "todo_api_ec2" {
      + name        = "todo-api-ec2"
      + role        = "todo-api-ec2"
      ...
    }

  # aws_iam_role.todo_api_ec2 will be created
  + resource "aws_iam_role" "todo_api_ec2" {
      + assume_role_policy    = jsonencode(
            {
              + Statement = [
                  + {
                      + Action    = "sts:AssumeRole"
                      + Effect    = "Allow"
                      + Principal = {
                          + Service = "ec2.amazonaws.com"
                        }
                    },
                ]
              + Version   = "2012-10-17"
            }
        )
      + description           = "Todo API on EC2 - read S3"
      + force_detach_policies = false
      + max_session_duration  = 3600
      + name                  = "todo-api-ec2"
      ...
    }

  # aws_iam_role.todo_s3_reader will be created
  + resource "aws_iam_role" "todo_s3_reader" {
      + assume_role_policy    = jsonencode(
            {
              + Statement = [
                  + {
                      + Action    = "sts:AssumeRole"
                      + Effect    = "Allow"
                      + Principal = {
                          + AWS = "arn:aws:iam::111122223333:role/aws-reserved/sso.amazonaws.com/ap-southeast-1/AWSReservedSSO_ClaudeLab_b2809c975e8f9722"
                        }
                    },
                ]
              + Version   = "2012-10-17"
            }
        )
      + max_session_duration  = 3600
      + name                  = "todo-s3-reader"
      ...
    }

  # aws_iam_role_policy.todo_s3_reader will be created
  + resource "aws_iam_role_policy" "todo_s3_reader" {
      + name        = "list-buckets-only"
      + policy      = jsonencode(
            {
              + Statement = [
                  + {
                      + Action   = [
                          + "s3:ListAllMyBuckets",
                          + "s3:GetBucketLocation",
                        ]
                      + Effect   = "Allow"
                      + Resource = "*"
                    },
                ]
              + Version   = "2012-10-17"
            }
        )
      ...
    }

  # aws_iam_role_policy_attachment.todo_api_ec2_s3 will be created
  + resource "aws_iam_role_policy_attachment" "todo_api_ec2_s3" {
      + policy_arn = "arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess"
      + role       = "todo-api-ec2"
    }

Plan: 5 to add, 0 to change, 0 to destroy.
```
</details>

Để ý ARN của role SSO: `role/aws-reserved/sso.amazonaws.com/ap-southeast-1/AWSReservedSSO_...`. Role do Identity Center tạo có **path** riêng, `/aws-reserved/sso.amazonaws.com/<region>/`. ARN trong phiên (`assumed-role/...`) không có path, nên phải dùng `aws_iam_session_context` để lấy đúng ARN đầy đủ.

```bash
terraform apply tfplan
```
```
aws_iam_role.todo_s3_reader: Creating...
aws_iam_role.todo_api_ec2: Creating...
aws_iam_role.todo_s3_reader: Creation complete after 1s [id=todo-s3-reader]
aws_iam_role.todo_api_ec2: Creation complete after 1s [id=todo-api-ec2]
aws_iam_role_policy.todo_s3_reader: Creating...
aws_iam_role_policy_attachment.todo_api_ec2_s3: Creating...
aws_iam_instance_profile.todo_api_ec2: Creating...
aws_iam_role_policy_attachment.todo_api_ec2_s3: Creation complete after 1s [id=todo-api-ec2/arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess]
aws_iam_role_policy.todo_s3_reader: Creation complete after 1s [id=todo-s3-reader:list-buckets-only]
aws_iam_instance_profile.todo_api_ec2: Creation complete after 8s [id=todo-api-ec2]

Apply complete! Resources: 5 added, 0 changed, 0 destroyed.

Outputs:

ec2_role_arn = "arn:aws:iam::111122223333:role/todo-api-ec2"
instance_profile_name = "todo-api-ec2"
reader_role_arn = "arn:aws:iam::111122223333:role/todo-s3-reader"
trusted_principal = "arn:aws:iam::111122223333:role/aws-reserved/sso.amazonaws.com/ap-southeast-1/AWSReservedSSO_ClaudeLab_b2809c975e8f9722"
```

Thử assume role mới:

```bash
aws sts assume-role --role-arn $(terraform output -raw reader_role_arn) \
  --role-session-name tf-test --query AssumedRoleUser.Arn --output text
```
```
arn:aws:sts::111122223333:assumed-role/todo-s3-reader/tf-test
```

Nếu lệnh này báo `AccessDenied` ngay sau apply, chờ vài giây rồi thử lại. IAM là hệ thống **nhất quán cuối cùng** (*eventually consistent*): thay đổi cần một lúc để lan ra mọi nơi.

Dọn:

```bash
terraform destroy
```
```
aws_iam_role_policy_attachment.todo_api_ec2_s3: Destruction complete after 1s
aws_iam_role_policy.todo_s3_reader: Destruction complete after 1s
aws_iam_instance_profile.todo_api_ec2: Destruction complete after 1s
aws_iam_role.todo_s3_reader: Destruction complete after 1s
aws_iam_role.todo_api_ec2: Destruction complete after 1s
Destroy complete! Resources: 5 destroyed.
```

#### Dọn tài nguyên

- Hai role tạo bằng console và instance profile kèm theo: đã xoá ở mục 6.4.
- Role và instance profile tạo bằng CLI: đã xoá ở cuối mục 6.4.
- Terraform: đã `terraform destroy`.
- Nếu bạn đã thêm profile `todo-reader` vào `~/.aws/config`, xoá đoạn đó đi (role không còn).

Kiểm tra:

```bash
aws iam list-roles --query "Roles[?starts_with(RoleName,'todo')].RoleName"
aws iam list-instance-profiles --query 'InstanceProfiles[].InstanceProfileName'
```

Cả hai phải in `[]`.

#### Tóm tắt

- Role là identity **không có credential cố định**. Ai được phép thì assume nó và nhận credential tạm thời (`ASIA...` + session token) từ **STS**.
- Role có hai policy: **trust policy** (ai được assume) và **permissions policy** (được làm gì). Assume được khi cả trust policy và policy của người gọi đều cho phép.
- `"AWS": "arn:aws:iam::<account>:root"` nghĩa là tin **cả tài khoản**, không phải root user.
- EC2 dùng role qua **instance profile**. Console tự tạo instance profile; CLI và Terraform thì phải tự tạo.
- Code chạy trên AWS không cần biết gì về role: SDK tự lấy credential theo credential chain.
- Thời hạn phiên: 15 phút tới Maximum session duration (1 tới 12 giờ). Role chaining tối đa 1 giờ.

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "ứng dụng trên EC2 cần truy cập S3/DynamoDB, cách an toàn nhất" | **IAM role** gắn qua **instance profile**. Không lưu access key trên máy |
| "Lambda cần ghi vào DynamoDB" | Thêm quyền vào **execution role** của Lambda |
| "container ECS cần đọc S3" | **Task role** (không phải task execution role) |
| "developer ở tài khoản A cần truy cập tài nguyên ở tài khoản B" | Role ở tài khoản B, trust policy tin tài khoản A; người ở A gọi `sts:AssumeRole` |
| "công ty bên thứ ba cần truy cập tài khoản của bạn" | Cross-account role + **External ID** |
| "người dùng đăng nhập bằng Active Directory / Okta của công ty để vào AWS" | **SAML 2.0 federation** hoặc IAM Identity Center |
| "app mobile cần credential tạm thời để upload S3" | **Cognito identity pool** (dùng `AssumeRoleWithWebIdentity` phía sau) |
| "CI/CD trên GitHub Actions deploy mà không lưu access key" | OIDC provider + role, `AssumeRoleWithWebIdentity` |
| "credential của role bị lộ, cần vô hiệu ngay" | **Revoke active sessions** trên role |
| "chỉ cho assume role quyền cao khi có MFA" | Condition `aws:MultiFactorAuthPresent` trong trust policy |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng chạy trên EC2 đang dùng access key của IAM user, lưu trong file cấu hình. Đội bảo mật yêu cầu bỏ key dài hạn. Cách nào đúng?

- A. Mã hoá file cấu hình bằng KMS.
- B. Tạo IAM role có quyền cần thiết, gắn vào máy qua instance profile, xoá access key khỏi máy; SDK tự lấy credential tạm thời.
- C. Lưu access key trong user data của máy EC2.
- D. Xoay vòng access key mỗi tuần.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Role cấp credential tạm thời qua instance metadata, tự làm mới, không có gì dài hạn trên máy. A, C, D vẫn là key dài hạn; C còn tệ hơn vì user data đọc được từ bên trong máy và từ API.
</details>

**Câu 2.** Trust policy của role `deploy` ở tài khoản B (222233334444) có `"Principal": {"AWS": "arn:aws:iam::111122223333:root"}`. Developer `an` ở tài khoản A (111122223333) gọi `sts:AssumeRole` vào `deploy` thì bị `AccessDenied`. Nguyên nhân khả dĩ nhất?

- A. `an` phải là root user của tài khoản A.
- B. Policy của `an` ở tài khoản A chưa cho phép `sts:AssumeRole` lên ARN của role `deploy`.
- C. Trust policy phải ghi tên `an` thay vì `root`.
- D. Cross-account role không tồn tại trong AWS.

<details markdown="1">
<summary>Đáp án</summary>

**B.** `:root` nghĩa là tài khoản A được tin, và tài khoản A tự quyết ai trong nó được assume, bằng identity policy. Vậy `an` cần policy cho phép `sts:AssumeRole` trên `arn:aws:iam::222233334444:role/deploy`. A sai: `root` ở đây không phải root user. C chặt hơn nhưng không bắt buộc.
</details>

**Câu 3.** Một công ty SaaS giám sát chi phí cần đọc dữ liệu billing trong tài khoản của bạn. Họ phục vụ hàng nghìn khách hàng. Ngoài cross-account role, bạn nên thêm gì để tránh việc một khách hàng khác lừa họ đọc tài khoản của bạn?

- A. Một IAM user với access key gửi cho công ty đó.
- B. Điều kiện `sts:ExternalId` trong trust policy, với giá trị duy nhất họ cấp riêng cho bạn.
- C. Mật khẩu root của bạn.
- D. Một bucket policy công khai.

<details markdown="1">
<summary>Đáp án</summary>

**B.** External ID chống *confused deputy*: bên thứ ba chỉ assume được role của bạn khi gửi đúng ID họ cấp cho bạn, nên khách hàng khác không thể khai ARN role của bạn để mượn quyền. A là key dài hạn. C và D thì không bao giờ.
</details>

**Câu 4.** Một job xử lý dữ liệu chạy 3 giờ, dùng credential lấy từ `sts:AssumeRole` với `DurationSeconds` mặc định. Job thường bị lỗi sau khoảng 1 giờ
 với lỗi `ExpiredToken`. Cách sửa phù hợp nhất?

- A. Dùng access key của root user.
- B. Tăng Maximum session duration của role lên 4 giờ và gọi `AssumeRole` với `DurationSeconds` = 14400, hoặc cho job tự assume lại trước khi hết hạn.
- C. Tắt hết hạn của credential.
- D. Đổi sang inline policy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mặc định phiên sống 1 giờ; role cho phép tối đa 12 giờ nếu bạn nâng Maximum session duration. Lưu ý: nếu job assume role từ **một phiên role khác** (role chaining) thì vẫn bị giới hạn 1 giờ, khi đó phải tự làm mới. C không có tuỳ chọn như vậy. A và D không liên quan.
</details>

**Câu 5.** Thông báo lỗi sau nói gì: `User: arn:aws:sts::111122223333:assumed-role/app-role/i-0abc123 is not authorized to perform: dynamodb:PutItem on resource: arn:aws:dynamodb:ap-southeast-1:111122223333:table/orders because no identity-based policy allows the dynamodb:PutItem action`?

- A. Bảng `orders` không tồn tại.
- B. Một máy EC2 (tên phiên là instance ID) đang dùng role `app-role`, và permissions policy của role thiếu quyền `dynamodb:PutItem` trên bảng `orders`.
- C. Trust policy của `app-role` sai.
- D. Máy EC2 thiếu access key.

<details markdown="1">
<summary>Đáp án</summary>

**B.** `assumed-role/app-role/i-0abc123`: role `app-role`, phiên do EC2 tạo nên tên phiên là instance ID. Phiên đã tồn tại, tức trust policy không có vấn đề (C sai). "no identity-based policy allows" là implicit deny: thêm `dynamodb:PutItem` trên ARN bảng vào permissions policy của role. D: máy dùng role thì không cần access key.
</details>

Bài tiếp theo trả lời câu hỏi cuối của IAM: khi có nhiều loại policy cùng lúc (identity, resource, boundary, SCP), AWS quyết định cho phép hay từ chối thế nào.
