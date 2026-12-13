---
layout: post
title:  "230. AWS cho backend developer (Bài 7: IAM phần 3: nhiều policy cùng lúc, AWS quyết định thế nào)."
date:   2026-11-30 09:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM, Security, Access Analyzer, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 7
---
Đến đây bạn đã gặp khá nhiều loại policy: policy gắn vào user và group (Bài 5), trust policy và permissions policy của role (Bài 6). Sắp tới còn có bucket policy của S3, key policy của KMS, và SCP của Organizations. Câu hỏi tự nhiên là: **khi một request chạm vào nhiều policy cùng lúc, và chúng nói khác nhau, thì AWS nghe ai?**

Bài này trả lời câu đó bằng một quy tắc ngắn, rồi kiểm chứng từng ý trên tài khoản thật. Bạn sẽ thấy bốn kiểu lỗi `AccessDenied` khác nhau, mỗi kiểu chỉ thẳng vào lớp policy đã chặn. Đọc được mấy dòng lỗi đó là bạn tự sửa quyền được mà không phải đoán.

> **Trong bài này**
> - Bạn sẽ làm được: giải thích vì sao một request được cho phép hay bị từ chối; dùng **explicit deny** để chặn chắc chắn; đặt **permissions boundary** làm "trần quyền" cho developer; thu hẹp quyền một phiên bằng **session policy**; mô phỏng resource-based policy cùng và khác tài khoản; dùng **IAM Access Analyzer** để tìm tài nguyên đang mở ra ngoài.
> - Lab: 45–60 phút. Chi phí: 0 đồng. Mọi thứ trong bài là IAM, Access Analyzer loại *external access* và một SQS queue trống, đều miễn phí.
> - Đề thi SAA-C03: D1. Câu hỏi kiểu "user có quyền Admin nhưng vẫn bị từ chối, vì sao?" hay "cách cho developer tự tạo role mà không leo quyền" xuất hiện thường xuyên.

> **Thuật ngữ trong bài**
> - **Explicit deny**: một statement `"Effect": "Deny"` khớp với request. Luôn thắng mọi Allow.
> - **Implicit deny**: không có statement nào Allow. Đây là mặc định của mọi request.
> - **Identity-based policy**: policy gắn vào user, group, role (Bài 5, 6).
> - **Resource-based policy**: policy gắn vào **tài nguyên**, có trường `Principal`. Ví dụ: bucket policy, SQS queue policy, trust policy của role.
> - **Permissions boundary**: một managed policy gắn vào user hoặc role để đặt **mức quyền tối đa**. Bản thân nó không cho quyền gì.
> - **Session policy**: policy truyền vào lúc assume role, chỉ có hiệu lực cho phiên đó, để **thu hẹp** quyền.
> - **SCP / RCP**: policy của AWS Organizations, đặt trần quyền cho cả tài khoản. Học kỹ ở Bài 50.

#### 1. Quy tắc trong một câu

Nhớ một câu này trước, phần còn lại của bài chỉ là chi tiết:

> **Mặc định là từ chối. Một Allow mở cửa. Một Deny đóng cửa, và không gì mở lại được.**

Trên VPS, bạn quen với chuyện tương tự. Một file có quyền `rw` cho user `deploy`, nhưng firewall chặn cổng thì vẫn không vào được. Mỗi lớp (firewall, SELinux, quyền file) đều phải "đồng ý". Chỉ một lớp nói không là xong.

AWS cũng có nhiều lớp. Mỗi lớp là một loại policy. Sơ đồ dưới là thứ tự AWS xét cho một request **trong cùng một tài khoản**:

![Sơ đồ quyết định 6 bước: 1 có Deny khớp thì từ chối; 2 SCP/RCP không cho thì từ chối; 3 resource-based policy cho đúng principal thì cho phép; 4 identity policy không cho thì từ chối (implicit deny); 5 permissions boundary không cho thì từ chối; 6 session policy không cho thì từ chối; qua hết thì cho phép. Khác tài khoản: cả identity policy bên gọi và resource policy bên nhận đều phải Allow]({{ site.baseurl }}/assets/images/post_230/evaluation-flow.svg)

Đọc sơ đồ từ trên xuống:

| Bước | Câu hỏi | Nếu trả lời "không ổn" | Khi nào bỏ qua bước này |
|---|---|---|---|
| 1 | Có Deny nào khớp không? | Từ chối ngay. Gọi là **explicit deny** | Không bao giờ bỏ qua |
| 2 | SCP / RCP có cho không? | Từ chối | Tài khoản không thuộc Organization (lab của chúng ta) |
| 3 | Resource-based policy có cho **đúng principal này** không? | Đi tiếp bước 4 | Tài nguyên không có resource policy (đa số service) |
| 4 | Identity-based policy có cho không? | Từ chối. Gọi là **implicit deny** | Không bao giờ bỏ qua |
| 5 | Permissions boundary có cho không? | Từ chối | Principal không gắn boundary |
| 6 | Session policy có cho không? | Từ chối | Phiên không có session policy |

Ba điều cần nhớ từ bảng:

- **Deny luôn thắng.** Bạn có `AdministratorAccess` mà dính một Deny thì vẫn bị chặn.
- **Allow phải có ở mọi lớp đang áp dụng.** Boundary, session policy, SCP không cho thêm quyền; chúng chỉ "lọc" bớt.
- **Trong cùng tài khoản, resource policy hoặc identity policy cho là đủ** (một trong hai). **Khác tài khoản thì cần cả hai**: phía người gọi phải có identity policy cho phép, phía tài nguyên phải có resource policy cho phép.

> Bước 3 có một ngoại lệ hay gây nhầm: nếu resource policy cho quyền **trực tiếp ARN của user**, boundary không chặn được nó. Nhưng nếu nó ghi **ARN của role**, boundary và session policy của phiên role vẫn có tác dụng. Thực tế, đừng thiết kế để resource policy "vượt" boundary. Coi boundary là trần cứng.

#### 2. Explicit deny: chặn chắc chắn

Allow là "cho thêm". Deny là "cấm hẳn". Bạn dùng Deny khi muốn một hàng rào mà không ai vô tình gỡ được bằng cách gắn thêm policy Allow.

Ví dụ: team todo được toàn quyền S3 để làm việc với object, nhưng **không ai được tạo hay xoá bucket** (việc đó để cho Terraform). Gắn `AmazonS3FullAccess` cho role, rồi thêm một inline policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "NoBucketCreateDelete",
      "Effect": "Deny",
      "Action": ["s3:CreateBucket", "s3:DeleteBucket"],
      "Resource": "*"
    }
  ]
}
```

Sau này có ai gắn thêm `AdministratorAccess` cho role này thì hai hành động trên vẫn bị cấm. Đó là sức mạnh của Deny.

Một vài mẫu Deny hay dùng:

| Mục đích | Statement Deny | Ghi chú |
|---|---|---|
| Chỉ cho dùng một số region | `"NotAction"` các service global + `Condition: StringNotEquals aws:RequestedRegion` | Thường đặt ở SCP (Bài 50) |
| Bắt buộc MFA cho thao tác nguy hiểm | Deny `iam:*`, `ec2:TerminateInstances`... khi `BoolIfExists aws:MultiFactorAuthPresent = false` | `IfExists` để không chặn nhầm request không có key này |
| Cấm tắt CloudTrail | Deny `cloudtrail:StopLogging`, `cloudtrail:DeleteTrail` | Bảo vệ log kiểm toán |
| Chỉ cho truy cập từ VPC công ty | Deny khi `StringNotEquals aws:SourceVpce` | Dùng cho bucket policy (Bài 9, 24) |

> **Cẩn thận với Deny + `NotAction` / `NotResource`.** `"Effect": "Deny", "NotAction": "s3:*"` nghĩa là **cấm mọi thứ không phải S3**, kể cả `sts:GetCallerIdentity`. Rất mạnh, rất dễ tự khoá mình. Thử trên simulator trước khi gắn.

#### 3. Permissions boundary: trần quyền cho developer

##### 3.1. Vấn đề boundary giải quyết

Bạn là người quản lý tài khoản. Developer `binh` cần tự tạo role cho Lambda của mình, vì mỗi tuần anh ấy làm vài function mới và không muốn chờ bạn. Bạn cho `binh` quyền `iam:CreateRole` và `iam:AttachRolePolicy`.

Vấn đề: `binh` giờ có thể tạo một role mới, gắn `AdministratorAccess`, rồi assume nó. Từ developer thành admin trong một phút. Đây gọi là **leo quyền** (*privilege escalation*).

Permissions boundary chặn đúng chỗ này. Boundary là một managed policy gắn vào user hoặc role, nói rằng: *dù identity policy cho gì đi nữa, principal này chỉ được dùng tối đa những quyền trong boundary*.

![Sơ đồ Venn: vòng Identity policy (iam:Get*, iam:List*, s3:*) giao với vòng Boundary (s3:*, logs:*). Phần giao s3:* là quyền dùng được, trừ CreateBucket và DeleteBucket bị Deny. iam:* bị boundary chặn; logs:* không ai cho quyền. Boundary chỉ thu hẹp, muốn có quyền vẫn phải có identity policy cho phép]({{ site.baseurl }}/assets/images/post_230/boundary-venn.svg)

Lab của bài dựng đúng sơ đồ trên:

| Thành phần | Nội dung | Vai trò |
|---|---|---|
| Role `todo-dev` | Trust policy tin role SSO của bạn (như Bài 6) | Để bạn đóng vai developer `binh` |
| Identity policy | `AmazonS3FullAccess` + `IAMReadOnlyAccess` | Quyền "được cấp" |
| Inline policy `deny-bucket-changes` | Deny `s3:CreateBucket`, `s3:DeleteBucket` | Hàng rào cứng |
| Boundary `todo-dev-boundary` | Allow `s3:*`, `logs:*` | Trần quyền |

Dự đoán kết quả trước khi chạy (hãy tự trả lời rồi mới đọc cột cuối):

| Hành động | Identity cho? | Boundary cho? | Deny? | Kết quả |
|---|---|---|---|---|
| `s3:ListAllMyBuckets` | Có | Có | Không | **Cho phép** |
| `s3:CreateBucket` | Có | Có | **Có** | Từ chối (explicit deny) |
| `iam:ListRoles` | Có | **Không** | Không | Từ chối (boundary chặn) |
| `logs:DescribeLogGroups` | **Không** | Có | Không | Từ chối (implicit deny) |

Dòng cuối là điểm hay nhầm nhất: boundary có `logs:*` nhưng role **không** đọc được log. Boundary không cho quyền; nó chỉ nói "tối đa được tới đây".

##### 3.2. Boundary gắn được vào đâu

| Câu hỏi | Trả lời |
|---|---|
| Gắn vào gì? | **User** hoặc **role**. Không gắn được vào group |
| Dùng loại policy nào? | Managed policy (AWS managed hoặc customer managed). Không dùng inline |
| Mỗi principal có mấy boundary? | Đúng **một** |
| Boundary có tính vào giới hạn 10 managed policy không? | Không. Nó nằm ở ô riêng |
| Boundary ảnh hưởng resource policy không? | Có, với role (xem ghi chú ở mục 1) |

##### 3.3. Mẫu "cho developer tự tạo role mà không leo quyền"

Đây là cách dùng boundary thật sự trong công ty. Bạn cho `binh` quyền tạo role, **nhưng chỉ khi role mới gắn đúng boundary của bạn**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CreateRolesOnlyWithBoundary",
      "Effect": "Allow",
      "Action": ["iam:CreateRole", "iam:PutRolePermissionsBoundary",
                 "iam:AttachRolePolicy", "iam:PutRolePolicy"],
      "Resource": "arn:aws:iam::111122223333:role/todo-*",
      "Condition": {
        "StringEquals": {
          "iam:PermissionsBoundary": "arn:aws:iam::111122223333:policy/todo-dev-boundary"
        }
      }
    },
    {
      "Sid": "NoBoundaryRemoval",
      "Effect": "Deny",
      "Action": ["iam:DeleteRolePermissionsBoundary", "iam:DeleteUserPermissionsBoundary"],
      "Resource": "*"
    },
    {
      "Sid": "NoBoundaryEdit",
      "Effect": "Deny",
      "Action": ["iam:CreatePolicyVersion", "iam:DeletePolicy", "iam:SetDefaultPolicyVersion"],
      "Resource": "arn:aws:iam::111122223333:policy/todo-dev-boundary"
    }
  ]
}
```

Ba statement, ba lỗ hổng được bịt:

1. Role mới **bắt buộc** mang boundary `todo-dev-boundary` (key `iam:PermissionsBoundary`). Gắn `AdministratorAccess` vào cũng vô ích: boundary cắt còn `s3:*`, `logs:*`.
2. Không gỡ boundary được.
3. Không sửa nội dung boundary được.

Ta không lab phần này vì nó cần một user thứ hai đăng nhập. Nhưng nếu bạn hiểu bảng dự đoán ở 3.1, bạn hiểu luôn mẫu này.

#### 4. Session policy: thu hẹp quyền cho một phiên

Ở Bài 6, `aws sts assume-role` có tham số `--policy` mà ta chưa dùng. Đó là **session policy**: bạn assume role nhưng xin **ít quyền hơn** role có.

Khi nào dùng? Ví dụ todo API cần đưa cho trình duyệt một credential để upload thẳng lên S3. Bạn không muốn đưa toàn bộ quyền của role, chỉ muốn "được `PutObject` vào đúng thư mục của user này, trong 15 phút". API gọi `AssumeRole` với session policy hẹp, rồi trả credential đó cho client.

| Tham số `AssumeRole` | Nghĩa là gì | Ghi chú |
|---|---|---|
| `--policy` | Một policy JSON viết thẳng | Tối đa 2.048 ký tự. AWS còn giới hạn riêng tổng kích thước (policy + tag phiên) sau khi nén; thực tế: giữ policy ngắn |
| `--policy-arns` | Tối đa 10 ARN managed policy | Dùng lại policy có sẵn |
| Quyền thật của phiên | **Giao** của quyền role và session policy | Session policy không bao giờ cho thêm quyền |

Session policy cũng dùng được với `AssumeRoleWithSAML`, `AssumeRoleWithWebIdentity` và `GetFederationToken`.

#### 5. Resource-based policy và truy cập khác tài khoản

##### 5.1. Resource policy khác identity policy ở đâu

| | Identity-based policy | Resource-based policy |
|---|---|---|
| Gắn vào | User, group, role | Tài nguyên: bucket S3, SQS queue, SNS topic, KMS key, Lambda function, ECR repo, Secrets Manager secret... |
| Có trường `Principal` | Không (principal là "người được gắn") | **Có**, bắt buộc: nói **ai** được làm |
| Cho tài khoản khác | Không cho trực tiếp được | **Được**, bằng cách ghi principal ở tài khoản khác |
| Ví dụ quen thuộc | `AmazonS3ReadOnlyAccess` | Bucket policy, trust policy của role |

Trust policy của role ở Bài 6 chính là một resource-based policy: tài nguyên là role, `Principal` là ai được assume.

##### 5.2. Cùng tài khoản và khác tài khoản

Giả sử bucket `todo-attachments-lab` thuộc tài khoản `111122223333`. Bucket policy cho phép đọc thư mục `uploads/`:

| Trường hợp | Identity policy bên gọi | Bucket policy | Kết quả |
|---|---|---|---|
| User `an` **cùng tài khoản** | Không có gì về S3 | Cho `an` | **Cho phép**. Một bên cho là đủ |
| User `partner` ở tài khoản **khác** | Không có gì về S3 | Cho `partner` | **Từ chối**. Tài khoản của `partner` chưa đồng ý |
| User `partner` ở tài khoản khác | Cho `s3:GetObject` lên bucket | Cho `partner` | **Cho phép**. Cả hai bên đều đồng ý |
| User `partner` ở tài khoản khác | Cho `s3:GetObject` lên bucket | Không nhắc tới `partner` | **Từ chối**. Bên tài nguyên chưa đồng ý |

Hình dung như hai công ty ký hợp đồng: cần chữ ký của **cả hai bên**. Trong cùng một công ty thì một chữ ký của người có thẩm quyền là đủ.

Mục 7.4 sẽ kiểm chứng cả bốn dòng này bằng simulator mà không cần tạo bucket thật.

#### 6. Lab bằng console

##### 6.1. Chuẩn bị role `todo-dev`

Ta tạo boundary policy và role bằng CLI cho nhanh (bạn đã tạo policy và role bằng console ở Bài 5, 6; các bước y hệt). Chạy các lệnh ở mục 7.1, **trừ** lệnh `put-role-permissions-boundary`. Phần gắn boundary ta làm bằng console để xem giao diện.

Mở **IAM → Roles → todo-dev**, tab **Permissions**. Role có ba policy, và mục **Permissions boundary** đang ghi *(not set)*:

![Tab Permissions của role todo-dev: AmazonS3FullAccess (AWS managed), deny-bucket-changes (Customer inline), IAMReadOnlyAccess (AWS managed). Bên dưới là mục Permissions boundary (not set) với nút Set permissions boundary]({{ site.baseurl }}/assets/images/post_230/console-01-role-policies.jpg)

##### 6.2. Gắn permissions boundary

Bấm **Set permissions boundary**. Console mở danh sách mọi managed policy (hơn 1.200 cái), vì boundary là một managed policy bình thường. Tìm `todo-dev-boundary`, chọn, bấm **Set boundary**:

![Trang Set permissions boundary on todo-dev: cảnh báo Setting the permissions boundary is an advanced feature, ô tìm kiếm todo-dev-boundary, 1 kết quả Customer managed đang được chọn, nút Set boundary]({{ site.baseurl }}/assets/images/post_230/console-02-set-boundary.jpg)

Dòng cảnh báo màu vàng nói đúng bản chất: *boundary có thể hạn chế quyền mà role đang có*. Nó không bao giờ cho thêm.

Quay lại role, mục **Permissions boundary (set)** giờ hiện `todo-dev-boundary`, kèm hai nút **Change boundary** và **Remove boundary**:

![Mục Permissions boundary (set) hiển thị todo-dev-boundary, Customer managed, cùng nút Change boundary và Remove boundary]({{ site.baseurl }}/assets/images/post_230/console-03-boundary-set.jpg)

##### 6.3. Đóng vai developer, gặp bốn kiểu kết quả

Thêm một profile vào `~/.aws/config` để "đội" role `todo-dev` (cách làm ở Bài 6, mục 6.2):

```ini
[profile todo-dev]
role_arn = arn:aws:iam::111122223333:role/todo-dev
source_profile = admin
role_session_name = binh
region = ap-southeast-1
```

Chạy bốn lệnh ứng với bốn dòng của bảng dự đoán:

```bash
aws s3 ls --profile todo-dev
aws iam list-roles --max-items 1 --profile todo-dev
aws s3 mb s3://todo-dev-test-bucket-7 --profile todo-dev
aws logs describe-log-groups --max-items 1 --profile todo-dev
```

<details markdown="1">
<summary>Output của 4 lệnh (lỗi đã xuống dòng cho dễ đọc)</summary>

```
$ aws s3 ls
(không in gì: tài khoản chưa có bucket nào, nhưng lệnh thành công)

$ aws iam list-roles --max-items 1
An error occurred (AccessDenied) when calling the ListRoles operation:
User: arn:aws:sts::111122223333:assumed-role/todo-dev/binh
is not authorized to perform: iam:ListRoles on resource: arn:aws:iam::111122223333:role/
because no permissions boundary allows the iam:ListRoles action.
Go to https://us-east-1.console.aws.amazon.com/iam/home?region=us-east-1#/authorization-details/xxxxxxxxxxxxxxxxxxxxxxxxx
for complete details, or call the GetRequestAuthorizationDetails API with the following authorization id: xxxxxxxxxxxxxxxxxxxxxxxxx

$ aws s3 mb s3://todo-dev-test-bucket-7
make_bucket failed: s3://todo-dev-test-bucket-7 An error occurred (AccessDenied) when calling the CreateBucket operation:
User: arn:aws:sts::111122223333:assumed-role/todo-dev/binh
is not authorized to perform: s3:CreateBucket on resource: "arn:aws:s3:::todo-dev-test-bucket-7"
with an explicit deny in an identity-based policy

$ aws logs describe-log-groups --max-items 1
An error occurred (AccessDeniedException) when calling the DescribeLogGroups operation:
User: arn:aws:sts::111122223333:assumed-role/todo-dev/binh
is not authorized to perform: logs:DescribeLogGroups on resource: arn:aws:logs:ap-southeast-1:111122223333:log-group::log-stream:
because no identity-based policy allows the logs:DescribeLogGroups action
```
</details>

Kết quả khớp bảng dự đoán. Và quan trọng hơn: **đuôi của mỗi thông báo lỗi nói thẳng lớp nào đã chặn**. Học thuộc mấy cụm này, bạn sẽ debug quyền nhanh gấp nhiều lần:

| Đuôi thông báo lỗi | Nghĩa là | Sửa ở đâu |
|---|---|---|
| `with an explicit deny in an identity-based policy` | Có statement Deny trong policy của user/role | Tìm Deny trong các policy gắn vào principal |
| `because no identity-based policy allows the X action` | Thiếu Allow | Thêm quyền X vào identity policy |
| `because no permissions boundary allows the X action` | Identity có cho, boundary thì không | Mở rộng boundary (nếu hợp lý) |
| `because no session policy allows the X action` | Session policy truyền lúc assume quá hẹp | Sửa tham số `--policy` của code gọi `AssumeRole` |
| `with an explicit deny in a service control policy` | SCP của Organization chặn | Hỏi người quản lý Organization (Bài 50) |
| `because no resource-based policy allows the X action` | Bucket policy, key policy... không cho | Sửa resource policy |

Để so sánh, lúc **chưa** gắn boundary, lệnh `iam list-roles` chạy bình thường:

```
$ aws iam list-roles --max-items 1 --query "Roles[].RoleName"
[
    "AWSReservedSSO_ClaudeLab_b2809c975e8f9722"
]
```

Không đổi một dòng identity policy nào, chỉ gắn boundary, quyền IAM biến mất.

##### 6.4. Trang chi tiết của một lần bị từ chối

Lỗi `iam:ListRoles` ở trên có kèm một đường link `authorization-details`. Đây là tính năng mới của IAM: mỗi lần bị từ chối, AWS lưu lại cách nó đã đánh giá request. Mở link đó trong trình duyệt (đăng nhập bằng tài khoản quản trị):

![Trang Access denied for iam:ListRoles: Request details gồm Operation iam:ListRoles, Authorization ID, Principal role todo-dev, Timestamp; phần Evaluation: Action iam:ListRoles, Resource arn:aws:iam::...:role/, Result Implicit deny; nút Copy URL]({{ site.baseurl }}/assets/images/post_230/console-04-auth-details.jpg)

Kéo xuống phần **Relevant policies**, AWS liệt kê từng lớp đã kiểm tra:

![Bảng Check & policy: Principal = Allow, Permissions boundary = Implicit deny (No policy at the permissions boundary level allows iam:ListRoles on this resource, so the request was denied), Session = Allow]({{ site.baseurl }}/assets/images/post_230/console-05-auth-checks.jpg)

Đây chính là sơ đồ ở mục 1, nhưng cho đúng request của bạn: lớp **Principal** (identity policy) cho phép, lớp **Session** cho phép, lớp **Permissions boundary** thì không. Bên dưới còn phần **Evaluation details** liệt kê mọi context key lúc đó (`aws:CurrentTime`, `aws:MultiFactorAuthPresent`, `aws:PrincipalAccount`...), rất có ích khi debug `Condition`.

Nút **Copy URL** ở góc trên dành cho developer: sao chép link gửi cho người quản trị, kèm câu "em cần quyền này". Người quản trị mở link là thấy ngay lớp nào chặn.

##### 6.5. Kiểm tra bằng Policy simulator

Simulator (Bài 5) cũng hiểu boundary. Vào **IAM → Policy simulator**, chế độ **Principal**, **Add identity** → chọn role `todo-dev`. Bảng bên trái hiện đủ các lớp: **Identity-based policies (3/3)**, **Permissions boundaries (1)**, **Resource-based policies (0)**, **Organization policies**.

Lần này ta thêm action bằng tab **Specify**: gõ tên action thay vì tìm trong danh sách. Mỗi lần **Add actions** chọn một service; làm ba lần cho S3, IAM, CloudWatch Logs:

![Hộp thoại Add actions for simulation, service S3, tab Specify: hai dòng s3: ListAllMyBuckets và s3: CreateBucket, nút Add more. Thông báo: The current wildcard selection will include 2 actions for the S3 service]({{ site.baseurl }}/assets/images/post_230/console-06-sim-specify-actions.jpg)

Bấm **Simulate**:

![Kết quả mô phỏng cho todo-dev với boundary todo-dev-boundary: S3 ListAllMyBuckets Allowed (Explicit allow in 1 statement); S3 CreateBucket Denied (Explicit deny found in 1 or more statements); IAM ListRoles Denied (Implicitly denied by a permissions boundary); CloudWatch Logs DescribeLogGroups Denied (Implicit deny due to no statement matching)]({{ site.baseurl }}/assets/images/post_230/console-07-sim-results.jpg)

Cột **Result details** nói lý do bằng lời: *Explicit deny found*, *Implicitly denied by a permissions boundary*, *Implicit deny due to no statement matching*. Khớp với lỗi thật ở 6.3.

Điểm hay của simulator: bạn thử "nếu bỏ boundary thì sao" mà **không phải gỡ thật**. Ở mục **Permissions boundaries**, chọn **None**, bấm **Simulate** lần nữa:

![Kết quả với Permissions boundaries = None: ListAllMyBuckets Allowed, CreateBucket Denied (explicit deny vẫn còn), ListRoles Allowed (Explicit allow in 1 statement), DescribeLogGroups Denied]({{ site.baseurl }}/assets/images/post_230/console-08-sim-no-boundary.jpg)

`ListRoles` chuyển sang **Allowed**. `CreateBucket` vẫn **Denied**, vì Deny nằm ở identity policy, không liên quan boundary.

> Chế độ **Custom** của simulator cho bạn dán policy JSON chưa tạo, nhưng (ở thời điểm viết) chỉ có ô cho identity policy và boundary. Muốn mô phỏng resource-based policy, ta dùng CLI ở mục 7.4.

##### 6.6. IAM Access Analyzer: ai ngoài tài khoản đang vào được?

Mọi thứ ở trên trả lời câu hỏi "**principal này** làm được gì". Access Analyzer trả lời câu hỏi ngược lại: "**tài nguyên của tôi** đang mở cho ai ở ngoài?". Ví dụ: một bucket lỡ cho cả Internet đọc, một role tin một tài khoản lạ, một KMS key chia sẻ cho đối tác cũ.

Vào **IAM → Access analyzer → Analyzer settings → Create analyzer**:

![Trang Create analyzer, mục Finding type có 3 lựa chọn: Resource analysis - External access (Cost: no additional cost, đang chọn), Resource analysis - Internal access (có phí), Principal analysis - Unused access (có phí)]({{ site.baseurl }}/assets/images/post_230/console-09-analyzer-types.jpg)

| Loại analyzer | Tìm gì | Chi phí | Dùng trong lab? |
|---|---|---|---|
| **Resource analysis - External access** | Tài nguyên có policy cho phép principal **ngoài vùng tin cậy** (tài khoản khác, public) | **Miễn phí** | Có |
| Resource analysis - Internal access | Ai **bên trong** tổ chức truy cập được tài nguyên quan trọng | Tính phí theo tài nguyên | Không |
| Principal analysis - Unused access | Role, user, access key, quyền **lâu không dùng** | Tính phí theo role/user mỗi tháng | Không |

Kéo xuống phần chi tiết:

![Phần Analyzer details: Name todo-external-access, Zone of trust: Current account, mục Service access nói một service-linked role sẽ được tạo, Tags: Project = aws-lab]({{ site.baseurl }}/assets/images/post_230/console-10-analyzer-details.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Region** | Analyzer chỉ quét tài nguyên trong region của nó | `ap-southeast-1` | Bật một analyzer ở **mỗi region** bạn dùng |
| **Name** | Tên analyzer | `todo-external-access` | Đặt theo quy ước của bạn |
| **Zone of trust** | "Vùng tin cậy". Truy cập từ **trong** vùng này không bị báo | Current account | Khi có Organization: chọn cả tổ chức, để chia sẻ giữa các tài khoản nội bộ không bị báo |
| **Service access** | Tạo service-linked role `AWSServiceRoleForAccessAnalyzer` để analyzer đọc policy | Tự động | Không đổi |
| **Tags** | Nhãn | `Project = aws-lab` | |

Bấm **Create analyzer**. Analyzer quét ngay mọi tài nguyên được hỗ trợ trong region.

Để có thứ cho nó "bắt", ta tạo một SQS queue (miễn phí khi không gửi tin) với policy cho `"Principal": "*"`, tức là **bất kỳ ai**, nhưng giới hạn trong dải IP `203.0.113.0/24`. Dải này dành riêng cho tài liệu, không ai trên Internet dùng, nên queue không thật sự bị lộ. Lệnh ở mục 7.5.

> Lúc chuẩn bị lab, tôi thử ghi một tài khoản bịa `999988887777` vào trust policy và queue policy. IAM và SQS đều từ chối với lỗi `Invalid principal in policy`. AWS kiểm tra principal có tồn tại không ngay khi bạn lưu policy. Vì vậy trong tài liệu bạn hay thấy `"Principal": "*"` kèm `Condition` thay vì một tài khoản giả.

Sau một hai phút, trang **External access** có hai finding:

![Analyzer todo-external-access, Findings (2): finding 1 là SQS Queue todo-partner-events, External principal = All Principals, Condition Source IP 203.0.113.0/24, Access level Write; finding 2 là IAM Role aws-reserved/sso..., Federated User, Access level Write, Tagging]({{ site.baseurl }}/assets/images/post_230/console-11-findings.jpg)

Mỗi dòng là một finding. Đọc các cột:

| Cột | Nghĩa là gì | Ví dụ ở trên |
|---|---|---|
| **Resource** | Tài nguyên đang mở ra ngoài | Queue `todo-partner-events` |
| **External principal** | Ai ở ngoài vào được | `All Principals` (= `*`) |
| **Condition** | Điều kiện đi kèm, nếu có | Source IP `203.0.113.0/24` |
| **Shared through** | Chia sẻ qua cơ chế nào (ví dụ grant của KMS) | `-` |
| **Access level** | Mức truy cập: Read, Write, List, Permissions management, Tagging | `Write` (`sqs:SendMessage`) |

Finding thứ hai bất ngờ hơn: role `AWSReservedSSO_ClaudeLab_...`. Đó là role mà IAM Identity Center tạo (Bài 2). Trust policy của nó tin một **SAML provider**, tức là danh tính đến từ ngoài IAM. Với analyzer, đó là "truy cập từ ngoài". Nhưng đây là điều ta **cố ý** làm.

Với mỗi finding, bạn chỉ có hai việc:

| Tình huống | Làm gì | Trạng thái finding |
|---|---|---|
| Truy cập này là **cố ý** (role SSO, đối tác đã ký hợp đồng) | **Archive** finding. Có thể tạo **archive rule** để tự archive các finding giống vậy sau này | `ARCHIVED` |
| Truy cập này là **lỗi** | Sửa policy của tài nguyên. Analyzer quét lại và tự đánh dấu | `RESOLVED` |
| Chưa xử lý | | `ACTIVE` |

Mục 7.5 làm cả hai việc bằng CLI.

> **Access Analyzer còn làm hai việc nữa, cũng miễn phí**:
> - **Policy validation**: khi bạn sửa JSON policy trong console, các cảnh báo hiện ở dưới ô JSON (Security, Errors, Warnings, Suggestions) chính là Access Analyzer. CLI: `aws accessanalyzer validate-policy` (mục 7.5).
> - **Generate policy**: trên trang role có mục *Generate policy based on CloudTrail events*. AWS đọc lịch sử gọi API của role trong tối đa 90 ngày và đề xuất một policy chỉ gồm các action thật sự dùng. Cách nhanh để đi tới least privilege.
>
> Các **custom policy checks** (`check-no-new-access`, `check-access-not-granted`, `check-no-public-access`) thì **tính phí theo mỗi lần gọi**. Chúng hữu ích trong CI/CD để chặn pull request mở rộng quyền, nhưng bài này không dùng.

#### 7. Làm bằng CLI

##### 7.1. Tạo boundary và role

Thư mục `~/aws-todo/cli/iam`. Ba file JSON:

<details markdown="1">
<summary>boundary.json, deny-bucket-changes.json, dev-trust.json</summary>

`boundary.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "MaxPermissions",
      "Effect": "Allow",
      "Action": ["s3:*", "logs:*"],
      "Resource": "*"
    }
  ]
}
```

`deny-bucket-changes.json`: nội dung ở mục 2.

`dev-trust.json`: thay ARN bằng role SSO của bạn (lấy như Bài 6, mục 6.1):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:role/aws-reserved/sso.amazonaws.com/ap-southeast-1/AWSReservedSSO_ClaudeLab_b2809c975e8f9722" },
      "Action": "sts:AssumeRole"
    }
  ]
}
```
</details>

```bash
aws iam create-policy --policy-name todo-dev-boundary \
  --description "Max permissions for todo developers" \
  --policy-document file://boundary.json --tags Key=Project,Value=aws-lab

aws iam create-role --role-name todo-dev \
  --assume-role-policy-document file://dev-trust.json --tags Key=Project,Value=aws-lab

aws iam attach-role-policy --role-name todo-dev --policy-arn arn:aws:iam::aws:policy/AmazonS3FullAccess
aws iam attach-role-policy --role-name todo-dev --policy-arn arn:aws:iam::aws:policy/IAMReadOnlyAccess
aws iam put-role-policy --role-name todo-dev --policy-name deny-bucket-changes \
  --policy-document file://deny-bucket-changes.json
```

<details markdown="1">
<summary>Output của create-policy</summary>

```json
{
    "Policy": {
        "PolicyName": "todo-dev-boundary",
        "PolicyId": "ANPA53BZ5SBPV6S7G2IBP",
        "Arn": "arn:aws:iam::111122223333:policy/todo-dev-boundary",
        "Path": "/",
        "DefaultVersionId": "v1",
        "AttachmentCount": 0,
        "PermissionsBoundaryUsageCount": 0,
        "IsAttachable": true,
        "CreateDate": "2026-12-08T01:51:01+00:00",
        "UpdateDate": "2026-12-08T01:51:01+00:00",
        "Tags": [
            {
                "Key": "Project",
                "Value": "aws-lab"
            }
        ]
    }
}
```

Để ý trường `PermissionsBoundaryUsageCount`: IAM đếm riêng số lần policy được **gắn làm policy thường** (`AttachmentCount`) và số lần được **dùng làm boundary**.
</details>

##### 7.2. Gắn, xem và gỡ boundary

```bash
aws iam put-role-permissions-boundary --role-name todo-dev \
  --permissions-boundary arn:aws:iam::111122223333:policy/todo-dev-boundary
aws iam get-role --role-name todo-dev --query Role.PermissionsBoundary
aws iam get-policy --policy-arn arn:aws:iam::111122223333:policy/todo-dev-boundary \
  --query 'Policy.{Attach:AttachmentCount,Boundary:PermissionsBoundaryUsageCount}'
```

```
{
    "PermissionsBoundaryType": "Policy",
    "PermissionsBoundaryArn": "arn:aws:iam::111122223333:policy/todo-dev-boundary"
}
{
    "Attach": 0,
    "Boundary": 1
}
```

Lệnh gỡ là `aws iam delete-role-permissions-boundary --role-name todo-dev`. Với user, đổi `role` thành `user` trong tên lệnh: `put-user-permissions-boundary`, `delete-user-permissions-boundary`.

##### 7.3. Mô phỏng bằng `simulate-principal-policy`

```bash
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::111122223333:role/todo-dev \
  --action-names s3:ListAllMyBuckets s3:CreateBucket iam:ListRoles logs:DescribeLogGroups \
  --query "EvaluationResults[].{Action:EvalActionName,Decision:EvalDecision}" --output table
```

```
--------------------------------------------
|          SimulatePrincipalPolicy         |
+-------------------------+----------------+
|         Action          |   Decision     |
+-------------------------+----------------+
|  s3:ListAllMyBuckets    |  allowed       |
|  s3:CreateBucket        |  explicitDeny  |
|  iam:ListRoles          |  implicitDeny  |
|  logs:DescribeLogGroups |  implicitDeny  |
+-------------------------+----------------+
```

CLI gộp "bị boundary chặn" và "không ai cho" chung thành `implicitDeny`. Muốn biết là lớp nào, xem trường `PermissionsBoundaryDecisionDetail`:

```bash
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::111122223333:role/todo-dev \
  --action-names iam:ListRoles \
  --query "EvaluationResults[0].{Decision:EvalDecision,Boundary:PermissionsBoundaryDecisionDetail,Matched:MatchedStatements[].SourcePolicyId}"
```

```json
{
    "Decision": "implicitDeny",
    "Boundary": {
        "AllowedByPermissionsBoundary": false
    },
    "Matched": []
}
```

`AllowedByPermissionsBoundary: false` là câu trả lời.

##### 7.4. Session policy và resource-based policy

**Session policy.** Assume `todo-dev` nhưng xin một phiên chỉ được đọc `uploads/` của một bucket (`session-policy.json`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::todo-attachments-lab/uploads/*"
    }
  ]
}
```

```bash
aws sts assume-role --role-arn arn:aws:iam::111122223333:role/todo-dev \
  --role-session-name binh --policy file://session-policy.json
# export AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_SESSION_TOKEN như Bài 6, mục 6.1
aws s3api list-buckets
```

```
An error occurred (AccessDenied) when calling the ListBuckets operation:
User: arn:aws:sts::111122223333:assumed-role/todo-dev/binh
is not authorized to perform: s3:ListAllMyBuckets
because no session policy allows the s3:ListAllMyBuckets action
```

Cùng role, cùng lệnh, ở 6.3 thì chạy được. Phiên này hẹp hơn vì session policy.

**Resource-based policy.** `simulate-custom-policy` nhận cả identity policy lẫn resource policy dưới dạng JSON, nên ta thử bốn dòng của bảng 5.2 mà không cần tạo bucket hay user thật.

Ba file:

- `bucket-policy.json`: cho `arn:aws:iam::111122223333:user/an` quyền `s3:GetObject` trên `todo-attachments-lab/uploads/*`.
- `bucket-policy-cross.json`: giống hệt, nhưng principal là `arn:aws:iam::999988887777:user/partner` (simulator không kiểm tra tài khoản có tồn tại không).
- `no-s3.json`: identity policy chỉ cho `s3:ListAllMyBuckets`, tức là "không có gì về object". `partner-s3.json`: identity policy cho `s3:GetObject` trên `uploads/*`.

<details markdown="1">
<summary>Nội dung bucket-policy.json</summary>

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AnReadsUploads",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:user/an" },
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::todo-attachments-lab/uploads/*"
    }
  ]
}
```
</details>

```bash
# Dòng 1: cùng tài khoản, identity không có gì, bucket policy cho "an"
aws iam simulate-custom-policy \
  --policy-input-list "$(cat no-s3.json)" \
  --resource-policy file://bucket-policy.json \
  --action-names s3:GetObject \
  --resource-arns arn:aws:s3:::todo-attachments-lab/uploads/a.png \
  --caller-arn arn:aws:iam::111122223333:user/an \
  --query "EvaluationResults[0].{Decision:EvalDecision,Matched:MatchedStatements[].SourcePolicyType}"

# Dòng 2-4: khác tài khoản. Thêm --resource-owner để simulator biết bucket thuộc ai
aws iam simulate-custom-policy \
  --policy-input-list "$(cat no-s3.json)" \
  --resource-policy file://bucket-policy-cross.json \
  --resource-owner arn:aws:iam::111122223333:root \
  --action-names s3:GetObject \
  --resource-arns arn:aws:s3:::todo-attachments-lab/uploads/a.png \
  --caller-arn arn:aws:iam::999988887777:user/partner \
  --query "EvaluationResults[0].{Decision:EvalDecision,Matched:MatchedStatements[].SourcePolicyType}"
```

> `--policy-input-list` nhận **danh sách các chuỗi JSON**. Viết `file://no-s3.json` sẽ bị lỗi `Policy input list item 1 has invalid content`, vì CLI hiểu nội dung file là cấu trúc chứ không phải một chuỗi. Dùng `"$(cat no-s3.json)"` như trên.

<details markdown="1">
<summary>Output của 4 trường hợp</summary>

```
--- 1. cùng tài khoản, identity không cho, bucket policy cho an
{
    "Decision": "allowed",
    "Matched": [
        "Resource Policy"
    ]
}
--- 2. khác tài khoản, identity không cho, bucket policy cho partner
{
    "Decision": "implicitDeny",
    "Matched": []
}
--- 3. khác tài khoản, identity cho (partner-s3.json), bucket policy cho partner
{
    "Decision": "allowed",
    "Matched": [
        "IAM Policy",
        "Resource Policy"
    ]
}
--- 4. khác tài khoản, identity cho, bucket policy KHÔNG nhắc tới partner (bucket-policy.json)
{
    "Decision": "implicitDeny",
    "Matched": []
}
```
</details>

Khớp bảng 5.2. Trường hợp 3 là trường hợp duy nhất khác tài khoản được cho phép, và `Matched` liệt kê **cả hai** loại policy: đúng "hai chữ ký".

##### 7.5. Access Analyzer bằng CLI

Tạo analyzer và queue để có finding:

```bash
aws accessanalyzer create-analyzer --analyzer-name todo-external-access \
  --type ACCOUNT --tags Project=aws-lab
aws sqs create-queue --queue-name todo-partner-events \
  --attributes file://queue-attrs.json --tags Project=aws-lab
```

<details markdown="1">
<summary>queue-attrs.json (policy nằm trong một chuỗi JSON)</summary>

SQS nhận policy dưới dạng **chuỗi** bên trong thuộc tính `Policy`, nên các dấu ngoặc kép phải được escape:

```json
{
  "Policy": "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"PartnerCanSend\",\"Effect\":\"Allow\",\"Principal\":\"*\",\"Action\":\"sqs:SendMessage\",\"Resource\":\"arn:aws:sqs:ap-southeast-1:111122223333:todo-partner-events\",\"Condition\":{\"IpAddress\":{\"aws:SourceIp\":\"203.0.113.0/24\"}}}]}"
}
```
</details>

Xem finding:

```bash
ANALYZER_ARN=$(aws accessanalyzer list-analyzers --query 'analyzers[0].arn' --output text)
aws accessanalyzer list-findings-v2 --analyzer-arn $ANALYZER_ARN \
  --query "findings[].{id:id,type:resourceType,status:status}" --output table
```

```
-----------------------------------------------------------------------
|                           ListFindingsV2                            |
+---------------------------------------+---------+-------------------+
|                  id                   | status  |       type        |
+---------------------------------------+---------+-------------------+
|  caf787ef-5c4f-4752-9b30-ed14ef779a22 |  ACTIVE |  AWS::IAM::Role   |
|  3c8cb242-0fed-476d-8cc0-d67729d24737 |  ACTIVE |  AWS::SQS::Queue  |
+---------------------------------------+---------+-------------------+
```

<details markdown="1">
<summary>Chi tiết finding của queue: get-finding-v2</summary>

```bash
aws accessanalyzer get-finding-v2 --analyzer-arn $ANALYZER_ARN --id 3c8cb242-0fed-476d-8cc0-d67729d24737
```

```json
{
    "findingDetails": [
        {
            "externalAccessDetails": {
                "action": [
                    "sqs:SendMessage"
                ],
                "condition": {
                    "aws:SourceIp": "203.0.113.0/24"
                },
                "isPublic": false,
                "principal": {
                    "AWS": "*"
                },
                "resourceControlPolicyRestriction": "NOT_APPLICABLE"
            }
        }
    ],
    "resource": "arn:aws:sqs:ap-southeast-1:111122223333:todo-partner-events",
    "status": "ACTIVE",
    "error": null,
    "createdAt": "2026-12-08T02:06:17.193000+00:00",
    "resourceType": "AWS::SQS::Queue",
    "findingType": "ExternalAccess",
    "resourceOwnerAccount": "111122223333",
    "analyzedAt": "2026-12-08T02:06:17.193000+00:00",
    "id": "3c8cb242-0fed-476d-8cc0-d67729d24737",
    "updatedAt": "2026-12-08T02:06:17.193000+00:00"
}
```

`isPublic: false` vì có điều kiện IP. Nếu bỏ `Condition`, finding sẽ là `isPublic: true`, và trên console được gắn nhãn public. `resourceControlPolicyRestriction` cho biết có RCP nào của Organization đang chặn truy cập này không.
</details>

Xử lý hai finding: archive cái cố ý, sửa cái sai.

```bash
# Role SSO: cố ý, archive
aws accessanalyzer update-findings --analyzer-arn $ANALYZER_ARN \
  --ids caf787ef-5c4f-4752-9b30-ed14ef779a22 --status ARCHIVED

# Queue: sai, gỡ policy rồi bảo analyzer quét lại ngay
aws sqs set-queue-attributes \
  --queue-url https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-partner-events \
  --attributes Policy=""
aws accessanalyzer start-resource-scan --analyzer-arn $ANALYZER_ARN \
  --resource-arn arn:aws:sqs:ap-southeast-1:111122223333:todo-partner-events

aws accessanalyzer list-findings-v2 --analyzer-arn $ANALYZER_ARN \
  --query "findings[].{id:id,type:resourceType,status:status}" --output table
```

```
-------------------------------------------------------------------------
|                            ListFindingsV2                             |
+---------------------------------------+-----------+-------------------+
|                  id                   |  status   |       type        |
+---------------------------------------+-----------+-------------------+
|  caf787ef-5c4f-4752-9b30-ed14ef779a22 |  ARCHIVED |  AWS::IAM::Role   |
|  3c8cb242-0fed-476d-8cc0-d67729d24737 |  RESOLVED |  AWS::SQS::Queue  |
+---------------------------------------+-----------+-------------------+
```

> Nếu không gọi `start-resource-scan`, analyzer vẫn tự phát hiện thay đổi, nhưng có thể mất vài phút tới vài chục phút. Lúc làm lab, finding của queue vẫn `ACTIVE` sau 2 phút chờ; quét lại thì chuyển `RESOLVED` ngay.

**Kiểm tra policy trước khi gắn** bằng `validate-policy` (miễn phí). Thử với một policy viết ẩu, `sloppy-policy.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:ListBucket", "iam:PassRole"],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": "s3:GetObjects",
      "Resource": "arn:aws:s3:::todo-attachments-lab/*"
    }
  ]
}
```

```bash
aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY \
  --policy-document file://sloppy-policy.json \
  --query "findings[].{Type:findingType,Issue:issueCode,Detail:findingDetails}"
```

```json
[
    {
        "Type": "SECURITY_WARNING",
        "Issue": "PASS_ROLE_WITH_STAR_IN_RESOURCE",
        "Detail": "Using the iam:PassRole action with wildcards (*) in the resource can be overly permissive because it allows iam:PassRole permissions on multiple resources. We recommend that you specify resource ARNs or add the iam:PassedToService condition key to your statement."
    },
    {
        "Type": "ERROR",
        "Issue": "INVALID_ACTION",
        "Detail": "The action s3:GetObjects does not exist."
    }
]
```

Hai lỗi thật: `iam:PassRole` trên `*` (cho phép gán **bất kỳ** role nào cho service, một đường leo quyền kinh điển) và gõ nhầm `GetObjects`. IAM sẽ vui vẻ lưu policy có action sai chính tả; nó chỉ không bao giờ khớp. `validate-policy` là bước nên chạy trong CI trước `terraform apply`.

| `--policy-type` | Dùng cho |
|---|---|
| `IDENTITY_POLICY` | Policy gắn vào user, group, role |
| `RESOURCE_POLICY` | Bucket policy, queue policy, trust policy... (thêm `--validate-policy-resource-type` để kiểm tra kỹ hơn, ví dụ `AWS::S3::Bucket`) |
| `SERVICE_CONTROL_POLICY` | SCP của Organizations |
| `RESOURCE_CONTROL_POLICY` | RCP của Organizations |

##### 7.6. Dọn phần console và CLI

```bash
aws sqs delete-queue --queue-url https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-partner-events
aws accessanalyzer delete-analyzer --analyzer-name todo-external-access
aws iam delete-role-permissions-boundary --role-name todo-dev
aws iam delete-role-policy --role-name todo-dev --policy-name deny-bucket-changes
aws iam detach-role-policy --role-name todo-dev --policy-arn arn:aws:iam::aws:policy/AmazonS3FullAccess
aws iam detach-role-policy --role-name todo-dev --policy-arn arn:aws:iam::aws:policy/IAMReadOnlyAccess
aws iam delete-role --role-name todo-dev
aws iam delete-policy --policy-arn arn:aws:iam::111122223333:policy/todo-dev-boundary
```

Thứ tự quan trọng như Bài 5, 6: gỡ hết policy khỏi role rồi mới xoá role; gỡ policy khỏi mọi nơi (kể cả vai trò boundary) rồi mới xoá policy.

#### 8. Lab bằng Terraform

Thư mục `~/aws-todo/infra/07-iam-evaluation`, chép `versions.tf`, `providers.tf`, `variables.tf` từ Bài 6.

`main.tf`:

```hcl
data "aws_caller_identity" "me" {}

data "aws_iam_session_context" "me" {
  arn = data.aws_caller_identity.me.arn
}

# ---------- 1. Permissions boundary: trần quyền của developer ----------
data "aws_iam_policy_document" "dev_boundary" {
  statement {
    sid       = "MaxPermissions"
    effect    = "Allow"
    actions   = ["s3:*", "logs:*"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "dev_boundary" {
  name        = "todo-dev-boundary"
  description = "Max permissions for todo developers"
  policy      = data.aws_iam_policy_document.dev_boundary.json
}

# ---------- 2. Role todo-dev ----------
data "aws_iam_policy_document" "dev_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = [data.aws_iam_session_context.me.issuer_arn]
    }
  }
}

resource "aws_iam_role" "dev" {
  name                 = "todo-dev"
  assume_role_policy   = data.aws_iam_policy_document.dev_trust.json
  permissions_boundary = aws_iam_policy.dev_boundary.arn
}

resource "aws_iam_role_policy_attachment" "dev_managed" {
  for_each = toset([
    "arn:aws:iam::aws:policy/AmazonS3FullAccess",
    "arn:aws:iam::aws:policy/IAMReadOnlyAccess",
  ])
  role       = aws_iam_role.dev.name
  policy_arn = each.value
}

# ---------- 3. Explicit deny: không ai trong role này được tạo/xoá bucket ----------
data "aws_iam_policy_document" "deny_bucket_changes" {
  statement {
    sid       = "NoBucketCreateDelete"
    effect    = "Deny"
    actions   = ["s3:CreateBucket", "s3:DeleteBucket"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "deny_bucket_changes" {
  name   = "deny-bucket-changes"
  role   = aws_iam_role.dev.id
  policy = data.aws_iam_policy_document.deny_bucket_changes.json
}

# ---------- 4. Access Analyzer (loại external access, miễn phí) ----------
resource "aws_accessanalyzer_analyzer" "external" {
  analyzer_name = "todo-external-access"
  type          = "ACCOUNT"
}
```

`outputs.tf`:

```hcl
output "dev_role_arn" {
  value = aws_iam_role.dev.arn
}

output "boundary_arn" {
  value = aws_iam_policy.dev_boundary.arn
}

output "analyzer_arn" {
  value = aws_accessanalyzer_analyzer.external.arn
}
```

Các thuộc tính mới so với Bài 6:

| Resource / thuộc tính | Nghĩa là gì | Ghi chú |
|---|---|---|
| `aws_iam_role.permissions_boundary` | ARN của policy dùng làm boundary | Với user: `aws_iam_user.permissions_boundary`. Không có resource riêng để "gắn boundary" |
| `aws_accessanalyzer_analyzer.type` | `ACCOUNT` hoặc `ORGANIZATION` (external access, miễn phí); `ACCOUNT_UNUSED_ACCESS`, `ORGANIZATION_UNUSED_ACCESS` (có phí); `ACCOUNT_INTERNAL_ACCESS`, `ORGANIZATION_INTERNAL_ACCESS` (có phí) | `ORGANIZATION` chỉ tạo được từ tài khoản quản lý hoặc delegated admin |
| `for_each = toset([...])` | Tạo nhiều attachment từ một danh sách | Thêm bớt policy chỉ cần sửa danh sách |

```bash
terraform init
terraform plan -out=tfplan
```

<details markdown="1">
<summary>Output của plan (rút gọn)</summary>

```
Terraform will perform the following actions:

  # aws_accessanalyzer_analyzer.external will be created
  + resource "aws_accessanalyzer_analyzer" "external" {
      + analyzer_name = "todo-external-access"
      + arn           = (known after apply)
      + id            = (known after apply)
      + region        = "ap-southeast-1"
      + tags_all      = {
          + "ManagedBy" = "terraform"
          + "Project"   = "aws-lab"
        }
      + type          = "ACCOUNT"
    }

  # aws_iam_policy.dev_boundary will be created
  + resource "aws_iam_policy" "dev_boundary" {
      + name             = "todo-dev-boundary"
      + policy           = jsonencode(
            {
              + Statement = [
                  + {
                      + Action   = [
                          + "s3:*",
                          + "logs:*",
                        ]
                      + Effect   = "Allow"
                      + Resource = "*"
                      + Sid      = "MaxPermissions"
                    },
                ]
              + Version   = "2012-10-17"
            }
        )
      ...
    }

  # aws_iam_role.dev will be created
  + resource "aws_iam_role" "dev" {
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
      + name                  = "todo-dev"
      + permissions_boundary  = (known after apply)
      ...
    }

  # aws_iam_role_policy.deny_bucket_changes will be created
  # aws_iam_role_policy_attachment.dev_managed["arn:aws:iam::aws:policy/AmazonS3FullAccess"] will be created
  # aws_iam_role_policy_attachment.dev_managed["arn:aws:iam::aws:policy/IAMReadOnlyAccess"] will be created

Plan: 6 to add, 0 to change, 0 to destroy.
```

`permissions_boundary = (known after apply)` vì ARN của policy boundary chỉ có sau khi tạo. Terraform tự hiểu phải tạo policy trước, role sau.
</details>

```bash
terraform apply tfplan
```

```
aws_accessanalyzer_analyzer.external: Creation complete after 0s [id=todo-external-access]
aws_iam_policy.dev_boundary: Creation complete after 2s [id=arn:aws:iam::111122223333:policy/todo-dev-boundary]
aws_iam_role.dev: Creation complete after 1s [id=todo-dev]
aws_iam_role_policy_attachment.dev_managed["arn:aws:iam::aws:policy/AmazonS3FullAccess"]: Creation complete after 1s [id=todo-dev/arn:aws:iam::aws:policy/AmazonS3FullAccess]
aws_iam_role_policy.deny_bucket_changes: Creation complete after 1s [id=todo-dev:deny-bucket-changes]
aws_iam_role_policy_attachment.dev_managed["arn:aws:iam::aws:policy/IAMReadOnlyAccess"]: Creation complete after 1s [id=todo-dev/arn:aws:iam::aws:policy/IAMReadOnlyAccess]

Apply complete! Resources: 6 added, 0 changed, 0 destroyed.

Outputs:

analyzer_arn = "arn:aws:access-analyzer:ap-southeast-1:111122223333:analyzer/todo-external-access"
boundary_arn = "arn:aws:iam::111122223333:policy/todo-dev-boundary"
dev_role_arn = "arn:aws:iam::111122223333:role/todo-dev"
```

Chạy lại bốn lệnh ở mục 6.3 với `--profile todo-dev`: kết quả giống hệt (một lệnh thành công, ba lệnh bị từ chối với ba lý do khác nhau).

Dọn:

```bash
terraform destroy
```

```
aws_accessanalyzer_analyzer.external: Destruction complete after 1s
aws_iam_role_policy.deny_bucket_changes: Destruction complete after 1s
aws_iam_role_policy_attachment.dev_managed["arn:aws:iam::aws:policy/IAMReadOnlyAccess"]: Destruction complete after 1s
aws_iam_role_policy_attachment.dev_managed["arn:aws:iam::aws:policy/AmazonS3FullAccess"]: Destruction complete after 1s
aws_iam_role.dev: Destruction complete after 2s
aws_iam_policy.dev_boundary: Destruction complete after 0s
Destroy complete! Resources: 6 destroyed.
```

#### Dọn tài nguyên

- Role `todo-dev`, policy `todo-dev-boundary`, analyzer và queue tạo bằng console/CLI: đã xoá ở mục 7.6.
- Terraform: đã `terraform destroy`.
- Xoá profile `todo-dev` khỏi `~/.aws/config`.
- Service-linked role `AWSServiceRoleForAccessAnalyzer` vẫn còn. Nó không tốn tiền, không làm gì khi không có analyzer, và sẽ được dùng lại nếu bạn bật analyzer sau này. Có thể để nguyên.

Kiểm tra:

```bash
aws iam list-roles --query "Roles[?starts_with(RoleName,'todo')].RoleName"
aws iam list-policies --scope Local --query 'Policies[].PolicyName'
aws accessanalyzer list-analyzers --query 'analyzers[].name'
aws sqs list-queues
```

Ba lệnh đầu phải in `[]`, lệnh cuối không in gì.

#### Tóm tắt

- Mặc định mọi request bị từ chối (**implicit deny**). Cần ít nhất một Allow. Một **explicit deny** ở bất kỳ policy nào thì thắng tất cả.
- Thứ tự xét: Deny tường minh trước, rồi SCP/RCP, resource policy, identity policy, permissions boundary, và cuối cùng là session policy.
- **Cùng tài khoản**: identity policy hoặc resource policy cho là đủ. **Khác tài khoản**: cả hai bên đều phải cho.
- **Permissions boundary** và **session policy** chỉ **thu hẹp** quyền, không bao giờ cho thêm. Quyền thật là phần giao.
- Mẫu cho developer tự tạo role an toàn: chỉ cho `iam:CreateRole` khi `iam:PermissionsBoundary` đúng boundary của bạn, và cấm gỡ hay sửa boundary.
- Đuôi thông báo `AccessDenied` nói rõ lớp nào chặn: `explicit deny in ...`, `no identity-based policy allows`, `no permissions boundary allows`, `no session policy allows`. Link `authorization-details` cho xem chi tiết từng lớp.
- **IAM Access Analyzer** (external access, miễn phí) tìm tài nguyên mở cho bên ngoài. Finding cố ý thì **archive**, sai thì sửa policy để nó thành **resolved**. `validate-policy` bắt lỗi policy trước khi gắn.

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "user có AdministratorAccess nhưng vẫn bị từ chối" | Có **explicit deny** ở đâu đó: identity policy, resource policy, boundary, hoặc **SCP** |
| "cho developer tạo IAM role cho Lambda mà không thể leo quyền" | **Permissions boundary** + điều kiện `iam:PermissionsBoundary` trên `iam:CreateRole` |
| "giới hạn quyền tối đa cho mọi tài khoản trong tổ chức, kể cả admin của tài khoản đó" | **SCP** (Bài 50). Boundary chỉ áp cho từng user/role |
| "user ở tài khoản B không đọc được bucket ở tài khoản A dù bucket policy đã cho" | Thiếu **identity policy ở tài khoản B**. Khác tài khoản cần cả hai bên |
| "tìm bucket, role, KMS key đang chia sẻ ra ngoài tài khoản/tổ chức" | **IAM Access Analyzer** (external access) |
| "tìm role, access key không dùng 90 ngày" | Access Analyzer **unused access**, hoặc **Access Advisor** / credential report (Bài 5) |
| "tạo policy least privilege dựa trên hoạt động thật" | Access Analyzer **policy generation** từ CloudTrail |
| "kiểm tra policy trước khi deploy trong pipeline" |
 Access Analyzer **validate-policy** / custom policy checks |
| "credential tạm thời cho client upload S3, chỉ đúng thư mục của user đó" | `AssumeRole` kèm **session policy** (hoặc presigned URL ở Bài 24) |
| "chặn mọi thao tác ngoài region ap-southeast-1" | Deny với `aws:RequestedRegion`, thường đặt ở **SCP** |

#### Câu hỏi ôn tập

**Câu 1.** User `an` nằm trong group `admins` (gắn `AdministratorAccess`). Người quản trị gắn thêm cho `an` một inline policy `{"Effect": "Deny", "Action": "s3:DeleteBucket", "Resource": "*"}`. `an` gọi `s3:DeleteBucket` trên một bucket của chính tài khoản. Kết quả?

- A. Cho phép, vì `AdministratorAccess` cho `*:*`.
- B. Cho phép, vì policy của group được ưu tiên hơn policy gắn trực tiếp.
- C. Từ chối, vì explicit deny luôn thắng mọi Allow.
- D. Tuỳ thứ tự gắn policy: cái gắn sau thắng.

<details markdown="1">
<summary>Đáp án</summary>

**C.** IAM không có khái niệm "ưu tiên" giữa các policy hay thứ tự gắn. Mọi policy được gộp lại; chỉ cần một Deny khớp là từ chối.
</details>

**Câu 2.** Role `etl` có identity policy cho `s3:*` và `dynamodb:*`. Role gắn permissions boundary cho `s3:*` và `sqs:*`. Role làm được gì?

- A. `s3:*`, `dynamodb:*` và `sqs:*`.
- B. Chỉ `s3:*`.
- C. `s3:*` và `sqs:*`.
- D. `s3:*` và `dynamodb:*`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Quyền thật là **giao** của identity policy và boundary. `dynamodb:*` bị boundary chặn; `sqs:*` có trong boundary nhưng identity policy không cho, mà boundary không tự cho quyền.
</details>

**Câu 3.** Bucket `reports` ở tài khoản A có bucket policy cho phép `arn:aws:iam::<B>:role/analytics` đọc object. Ứng dụng ở tài khoản B dùng role `analytics` nhưng vẫn nhận `AccessDenied`. Role `analytics` chỉ có policy cho DynamoDB. Cách sửa?

- A. Thêm vào role `analytics` (ở tài khoản B) một identity policy cho `s3:GetObject` trên `arn:aws:s3:::reports/*`.
- B. Bật public access cho bucket `reports`.
- C. Tạo access key cho một IAM user ở tài khoản A và đưa cho tài khoản B.
- D. Thêm `"Principal": "*"` vào bucket policy.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Truy cập khác tài khoản cần cả hai bên đồng ý: bên A đã có bucket policy, bên B còn thiếu identity policy. B và D mở bucket cho cả thế giới. C dùng key dài hạn và phá mô hình role.
</details>

**Câu 4.** Công ty muốn cho các developer tự tạo IAM role cho Lambda function của họ, nhưng không cho phép ai tự cấp cho mình quyền cao hơn mức "S3, DynamoDB, CloudWatch Logs". Giải pháp phù hợp nhất?

- A. Cho developer `IAMFullAccess` và review hằng tuần.
- B. Tạo permissions boundary chứa S3, DynamoDB, Logs; cho developer `iam:CreateRole` chỉ khi `iam:PermissionsBoundary` bằng ARN boundary đó; Deny việc gỡ hoặc sửa boundary.
- C. Gắn SCP cấm `iam:CreateRole` cho toàn tổ chức.
- D. Dùng session policy khi developer đăng nhập.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đây là mẫu delegation chuẩn bằng permissions boundary. A cho phép leo quyền. C chặn luôn việc developer cần làm. D chỉ giới hạn phiên của developer, không giới hạn role mới mà họ tạo ra.
</details>

**Câu 5.** Đội bảo mật cần biết **tài nguyên nào** trong tài khoản (bucket S3, IAM role, KMS key, SQS queue...) đang cho phép truy cập từ **ngoài tổ chức**, và muốn được cảnh báo khi có cái mới. Dùng gì, với chi phí thấp nhất?

- A. IAM Access Analyzer với analyzer loại external access, zone of trust là tổ chức.
- B. Tự viết script đọc mọi resource policy mỗi đêm.
- C. IAM credential report.
- D. IAM Policy simulator.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Analyzer external access miễn phí, tự quét khi policy thay đổi và tạo finding. C chỉ liệt kê user và credential. D trả lời "principal này làm được gì", không trả lời "tài nguyên này mở cho ai". B làm lại thứ AWS đã có sẵn.
</details>

Ba bài IAM kết thúc ở đây. Bạn đã biết ai được làm gì trên AWS, và vì sao. Bài tiếp theo bắt đầu phần mạng: **VPC**, "trung tâm dữ liệu riêng" nơi todo API của chúng ta sẽ sống, cùng subnet, route table và câu hỏi muôn thuở "máy này ra Internet bằng đường nào".
