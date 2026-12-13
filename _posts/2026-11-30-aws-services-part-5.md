---
layout: post
title:  "228. AWS cho backend developer (Bài 5: IAM phần 1: user, group và cách đọc một policy)."
date:   2026-11-30 08:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM, Security, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 5
---
Todo API ở Bài 4 lưu dữ liệu vào một file trên đĩa. Sau này nó sẽ lưu file đính kèm (ảnh, PDF) lên S3. Ngay khi làm vậy, bạn gặp câu hỏi: **ai** được đọc, ghi các file đó? Code của API được ghi vào thư mục `uploads/`. Đồng nghiệp mới vào team chỉ nên xem, không nên xoá. Không ai nên đụng vào thư mục khác.

Trên VPS, bạn trả lời câu hỏi này bằng Linux user, group và `chmod`. Trên AWS, bạn trả lời bằng **IAM** (Identity and Access Management). Mọi request tới AWS, từ console, CLI, SDK hay từ một service khác, đều đi qua IAM. Hiểu IAM là hiểu vì sao một lệnh chạy được và vì sao nó bị `AccessDenied`.

IAM có ba bài. Bài này nói về **user, group và policy**, và quan trọng nhất là **đọc được một policy JSON**. Bài 6 nói về **role**, thứ mà ứng dụng thật dùng. Bài 7 nói AWS quyết định cho phép hay từ chối thế nào khi có nhiều policy cùng lúc.

> **Trong bài này**
> - Bạn sẽ làm được: đọc và viết policy JSON (hiểu từng trường), tạo policy, group, user bằng console, CLI và Terraform, kiểm tra quyền bằng Policy Simulator mà không cần tạo tài nguyên thật.
> - Lab: 45–60 phút. Chi phí: 0 đồng. IAM miễn phí hoàn toàn.
> - Đề thi SAA-C03: D1 Design Secure Architectures (khoảng 30% đề), phần IAM xuất hiện ở rất nhiều câu.

> **Thuật ngữ trong bài**
> - **Principal**: "ai" đang gửi request. Có thể là một IAM user, một role, một service AWS, hay root.
> - **Identity**: thứ có thể gắn quyền vào: user, group, role.
> - **Policy**: một văn bản JSON liệt kê các quyền: cho phép hay từ chối, hành động nào, trên tài nguyên nào, trong điều kiện nào.
> - **Action**: một thao tác API, viết dạng `service:TenThaoTac`, ví dụ `s3:GetObject`.
> - **ARN** (Amazon Resource Name): "địa chỉ" duy nhất của một tài nguyên AWS, ví dụ `arn:aws:s3:::todo-attachments-lab`.
> - **Least privilege**: chỉ cấp đúng quyền cần dùng, không hơn.

#### 1. IAM nhìn từ góc VPS

Nếu bạn đã quản lý một server Linux, phần lớn khái niệm IAM đều có "bản gốc" quen thuộc:

| Trên VPS Linux | Trên AWS IAM | Khác nhau ở đâu |
|---|---|---|
| Linux user `deploy` | **IAM user** | IAM user sống ở cấp tài khoản AWS, không gắn với máy nào |
| Group `sudo`, `www-data` | **IAM group** | Group IAM chỉ để gom quyền, không lồng nhau được |
| Quyền file `rwx`, `/etc/sudoers` | **Policy** | Policy chi tiết hơn nhiều: tới từng thao tác API, từng tài nguyên, có điều kiện |
| Mật khẩu đăng nhập SSH | **Console password** | Dùng để vào web console |
| SSH key | **Access key** (key ID + secret) | Dùng cho CLI và SDK. Key dài hạn, lộ là mất |
| Service account chạy app (`systemd` user) | **IAM role** | Role không có mật khẩu hay key cố định, chỉ cấp credential tạm thời (Bài 6) |
| `root` | **Root user** của tài khoản | Không giới hạn được bằng policy. Khoá lại, chỉ dùng cho vài việc đặc biệt (Bài 2) |

Một khác biệt lớn: IAM là **global**. User, group, role, policy không thuộc Region nào. Trên console, khi mở IAM, ô Region ở góc phải chuyển thành **Global**.

#### 2. Bốn câu hỏi của mọi request

Mỗi khi có request tới AWS, IAM trả lời bốn câu hỏi:

1. **Ai** gửi? (principal) Ví dụ user `binh`.
2. **Làm gì?** (action) Ví dụ `s3:GetObject`, tức tải một file từ S3.
3. **Trên tài nguyên nào?** (resource) Ví dụ file `uploads/a.png` trong bucket `todo-attachments-lab`.
4. **Trong điều kiện nào?** (condition) Ví dụ request đến từ IP công ty, hoặc có dùng HTTPS.

Rồi IAM tìm trong các policy của principal xem có câu nào **cho phép** đúng tổ hợp đó không. Quy tắc nền tảng:

- **Mặc định là từ chối.** Một user mới tạo không làm được gì cả. Gọi là *implicit deny*.
- **Allow mở ra.** Chỉ những gì có câu `Allow` khớp mới được làm.
- **Deny rõ ràng luôn thắng.** Nếu có câu `Deny` khớp, mọi `Allow` khác đều vô nghĩa. Gọi là *explicit deny*. Bài 7 nói chi tiết.

![Sơ đồ: user binh và an là thành viên group todo-backend; group được gắn policy TodoAttachmentsAccess gồm hai statement: Allow s3:ListBucket trên bucket khi s3:prefix khớp uploads/*, và Allow s3:GetObject, s3:PutObject trên object uploads/*. Khi binh gửi request GetObject, AWS gom mọi policy của binh; có Allow khớp thì Allowed, không gì khớp thì Denied]({{ site.baseurl }}/assets/images/post_228/user-group-policy.svg)

#### 3. Các loại identity, và khi nào dùng loại nào

| Identity | Là gì | Dùng khi nào |
|---|---|---|
| **Root user** | Email + mật khẩu tạo tài khoản | Gần như không bao giờ. Bật MFA, cất đi (Bài 2) |
| **Identity Center user** | User của IAM Identity Center, đăng nhập qua access portal, nhận credential tạm thời | **Con người** đăng nhập console và CLI. Cách ta đang dùng từ Bài 2 |
| **IAM user** | User nằm trong chính tài khoản, có thể có mật khẩu console và access key dài hạn | Ít dùng cho người. Chủ yếu cho phần mềm chạy **ngoài AWS** không hỗ trợ role, hoặc hệ thống cũ |
| **IAM group** | Tập hợp IAM user để gắn quyền chung | Luôn gắn quyền qua group thay vì từng user |
| **IAM role** | Danh tính không có credential cố định, ai được phép thì "đội" vào để nhận credential tạm thời | **Ứng dụng** chạy trên EC2, ECS, Lambda; truy cập chéo tài khoản (Bài 6) |

Tại sao bài này vẫn học IAM user và group nếu ít dùng cho người? Vì:

- Policy viết cho user, group hay role đều **giống hệt nhau**. Học đọc policy ở đây là dùng được cho mọi chỗ.
- Đề SAA hỏi nhiều về user, group, access key.
- Bạn sẽ gặp IAM user ở các công ty chưa chuyển sang Identity Center.

Vài giới hạn của group cần nhớ:

- Group **không lồng nhau** được. Không có "group trong group".
- Một user ở tối đa **10 group**.
- Group **không phải principal**. Bạn không thể ghi "cho phép group X" trong policy của một bucket. Chỉ ghi được user hoặc role.

#### 4. Đọc một policy JSON, từng dòng một

Đây là policy ta sẽ tạo trong lab. Nó cho todo API quyền làm việc với thư mục `uploads/` trong bucket chứa file đính kèm:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListUploadsFolder",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::todo-attachments-lab",
      "Condition": {
        "StringLike": { "s3:prefix": ["uploads/*"] }
      }
    },
    {
      "Sid": "ReadWriteUploads",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::todo-attachments-lab/uploads/*"
    }
  ]
}
```

Bucket `todo-attachments-lab` **chưa tồn tại**, và không cần tồn tại. Policy chỉ là văn bản mô tả quyền; IAM không kiểm tra tài nguyên có thật hay không. Ta sẽ tạo bucket thật ở Bài 23, với tên duy nhất toàn cầu.

Đọc bằng lời: *"Được liệt kê bucket `todo-attachments-lab`, nhưng chỉ phần nằm trong `uploads/`. Được tải về và tải lên file trong `uploads/`."* Không có gì khác. Không xoá được, không đụng thư mục khác, không đụng bucket khác.

Giờ từng trường:

| Trường | Bắt buộc? | Nghĩa là gì | Lưu ý |
|---|---|---|---|
| `Version` | Nên có | Phiên bản **cú pháp** của ngôn ngữ policy, không phải phiên bản của bạn | Luôn ghi `"2012-10-17"`. Thiếu nó thì biến `${aws:username}` sẽ không hoạt động |
| `Statement` | Có | Danh sách các câu quyền. Mỗi câu là một object | Một policy có thể có nhiều câu |
| `Sid` | Không | Tên của câu, để người đọc hiểu | Chỉ chữ và số, không dấu cách. Simulator và log hiện tên này |
| `Effect` | Có | `Allow` hoặc `Deny` | Không có giá trị thứ ba |
| `Action` | Có* | Thao tác API, dạng `service:TenThaoTac` | Một chuỗi hoặc một mảng. Không phân biệt hoa thường. Dùng được `*` |
| `Resource` | Có* | ARN của tài nguyên mà câu này áp dụng | Một chuỗi hoặc một mảng. Dùng được `*` và `?` |
| `Condition` | Không | Điều kiện thêm để câu này có hiệu lực | Xem mục 4.3 |
| `Principal` | Không ở đây | "Ai" được áp dụng | **Chỉ có** trong resource-based policy, ví dụ bucket policy (Bài 7). Policy gắn vào user/group/role không có trường này, vì principal chính là identity được gắn |

\* Có thể dùng `NotAction` / `NotResource` thay cho `Action` / `Resource`, nghĩa là "mọi thứ trừ những cái này". Ít dùng và dễ hiểu sai; gặp trong đề thì đọc thật chậm.

##### 4.1. Action: tên thao tác API

Mỗi service có một tiền tố: `s3`, `ec2`, `dynamodb`, `iam`, `sqs`... Tên thao tác trùng với tên API, cũng trùng với lệnh CLI đổi sang PascalCase: lệnh `aws s3api get-object` tương ứng action `s3:GetObject`.

Dấu `*` là ký tự đại diện:

| Viết | Nghĩa |
|---|---|
| `s3:GetObject` | Đúng một thao tác |
| `s3:Get*` | Mọi thao tác bắt đầu bằng `Get`: `GetObject`, `GetBucketPolicy`, `GetObjectAcl`... |
| `s3:*` | Mọi thao tác của S3, kể cả xoá bucket |
| `*` | Mọi thao tác của mọi service |

`s3:Get*` trông vô hại nhưng gồm hàng chục thao tác, kể cả đọc policy và cấu hình của bucket. Viết rõ tên từng thao tác là cách an toàn nhất. Console tạo policy chia action theo **access level**: List, Read, Write, Permissions management, Tagging. Nhóm *Permissions management* (ví dụ `s3:PutBucketPolicy`) là nhóm nguy hiểm nhất, vì ai có nó có thể tự cấp thêm quyền.

##### 4.2. Resource: ARN

ARN có khuôn chung:

```
arn:partition:service:region:account-id:resource
```

| Phần | Ví dụ | Nghĩa |
|---|---|---|
| `partition` | `aws` | Gần như luôn là `aws`. Khác ở Trung Quốc (`aws-cn`) và GovCloud (`aws-us-gov`) |
| `service` | `s3`, `iam`, `dynamodb` | Service sở hữu tài nguyên |
| `region` | `ap-southeast-1` | Để trống với service global như IAM, S3 |
| `account-id` | `111122223333` | Để trống với S3, vì tên bucket đã duy nhất toàn cầu |
| `resource` | `user/binh`, `table/todos` | Loại tài nguyên và tên, tuỳ service |

Một vài ARN thực tế:

```
arn:aws:iam::111122223333:user/binh                      # IAM user (không có region)
arn:aws:s3:::todo-attachments-lab                        # bucket (không region, không account)
arn:aws:s3:::todo-attachments-lab/uploads/a.png          # một object trong bucket
arn:aws:dynamodb:ap-southeast-1:111122223333:table/todos # bảng DynamoDB (đủ mọi phần)
```

**Lỗi phổ biến nhất với S3**: nhầm bucket và object. Hai câu trong policy của ta có hai Resource khác nhau là có lý do:

- `s3:ListBucket` là thao tác trên **bucket**. Resource phải là `arn:aws:s3:::todo-attachments-lab` (không có `/`).
- `s3:GetObject`, `s3:PutObject` là thao tác trên **object**. Resource phải là `arn:aws:s3:::todo-attachments-lab/...`.

Viết `ListBucket` với resource `.../uploads/*` thì không bao giờ khớp, và bạn sẽ nhận `AccessDenied` dù policy "trông đúng". Trang [Service Authorization Reference](https://docs.aws.amazon.com/service-authorization/latest/reference/reference_policies_actions-resources-contextkeys.html) liệt kê, cho mỗi action, nó áp dụng lên loại resource nào và dùng được condition key nào.

##### 4.3. Condition: thêm điều kiện

`Condition` có ba tầng lồng nhau: ngoài cùng là **toán tử**, bên trong là **condition key**, và trong cùng là **giá trị**.

```json
"Condition": {
  "StringLike": { "s3:prefix": ["uploads/*"] }
}
```

- `StringLike` là toán tử: so sánh chuỗi, cho phép `*` và `?`.
- `s3:prefix` là condition key: với `ListBucket`, đó là tham số `prefix` client gửi lên, tức thư mục muốn liệt kê.
- `["uploads/*"]` là giá trị. Nhiều giá trị trong mảng thì khớp **một trong số đó** là được (logic OR).

Nhiều toán tử trong một `Condition`, hoặc nhiều key trong một toán tử, thì phải khớp **tất cả** (logic AND).

Hệ quả thú vị: nếu client gọi `ListBucket` **không** truyền `prefix`, key `s3:prefix` không có giá trị, điều kiện không khớp, request bị từ chối. Đúng ý ta: không cho liệt kê cả bucket.

Toán tử và key hay gặp:

| Toán tử | Dùng cho | Ví dụ |
|---|---|---|
| `StringEquals`, `StringLike` | So sánh chuỗi chính xác / có `*` | `"aws:RequestedRegion": "ap-southeast-1"` |
| `StringNotEquals` | Khác chuỗi | Thường đi với `Deny` |
| `IpAddress`, `NotIpAddress` | Dải IP (CIDR) | `"aws:SourceIp": "203.0.113.0/24"` |
| `Bool` | Đúng/sai | `"aws:SecureTransport": "false"` (request không dùng HTTPS) |
| `DateGreaterThan`, `DateLessThan` | Thời gian | `"aws:CurrentTime": "2027-01-01T00:00:00Z"` |
| `ArnLike`, `ArnEquals` | So sánh ARN | `"aws:SourceArn": "arn:aws:sns:..."` |

Key có tiền tố `aws:` là **global**, dùng được với mọi service: `aws:SourceIp`, `aws:SecureTransport`, `aws:MultiFactorAuthPresent`, `aws:PrincipalTag/team`, `aws:RequestedRegion`. Key có tiền tố service (`s3:prefix`, `ec2:InstanceType`) chỉ dùng được với service đó.

Thêm `IfExists` vào cuối toán tử (`StringEqualsIfExists`) nghĩa là: nếu request không có key này thì coi như khớp. Dùng khi một câu bao nhiều action mà chỉ vài action có key đó.

#### 5. Ba loại policy gắn vào identity

| Loại | Ai viết, ai quản lý | Gắn được vào | Dùng khi nào |
|---|---|---|---|
| **AWS managed** | AWS viết và cập nhật. Bạn không sửa được | Nhiều identity | Bắt đầu nhanh. Ví dụ `ReadOnlyAccess`, `AmazonS3ReadOnlyAccess`. Thường rộng hơn mức cần |
| **Customer managed** | Bạn viết, nằm trong tài khoản bạn | Nhiều identity | **Mặc định nên dùng.** Tái sử dụng, có lịch sử phiên bản |
| **Inline** | Bạn viết, nhúng thẳng vào một identity | Đúng một identity, xoá identity là xoá policy | Quyền đặc biệt chỉ dành cho một identity, không muốn ai gắn nhầm vào chỗ khác |

Vài con số nên biết:

| Giới hạn | Giá trị |
|---|---|
| Managed policy gắn vào một user, group hoặc role | 10 (xin tăng được tới 20) |
| Kích thước một managed policy | 6.144 ký tự (không tính khoảng trắng) |
| Kích thước inline policy | user 2.048, group 5.120, role 10.240 ký tự |
| Số phiên bản lưu của một customer managed policy | 5 |

Trong AWS managed có nhóm đặc biệt gọi là **job function**: `AdministratorAccess`, `PowerUserAccess` (mọi thứ trừ quản lý IAM và Organizations), `ReadOnlyAccess`, `ViewOnlyAccess` (chỉ xem danh sách, không đọc dữ liệu), `Billing`. Permission set `ClaudeLab` ở Bài 2 dựa trên `AdministratorAccess`.

#### 6. Lab bằng console: policy, group, user, kiểm tra quyền

Mục tiêu lab: tạo policy `TodoAttachmentsAccess`, group `todo-backend` gắn policy đó, user `binh` trong group. Rồi kiểm tra `binh` làm được gì bằng **Policy Simulator**, một công cụ thử quyền mà không cần tạo bucket hay đăng nhập bằng `binh`.

Đăng nhập console bằng access portal như Bài 2, mở service **IAM**. Trang Dashboard cho thấy tài khoản lab hiện có gì:

![IAM Dashboard: 0 user group, 0 user, 11 role, 0 customer managed policy, 1 identity provider]({{ site.baseurl }}/assets/images/post_228/console-01-iam-dashboard.jpg)

11 role kia là các *service-linked role* AWS tự tạo khi bạn bật một số service (Bài 6). Identity provider là của IAM Identity Center.

##### 6.1. Tạo policy

**Policies → Create policy**. Trang **Specify permissions** có **Policy editor** hai chế độ: **Visual** (chọn bằng chuột) và **JSON** (viết tay). Hai chế độ đồng bộ với nhau, đổi qua lại được.

Ở chế độ Visual, chọn service **S3**. Phần **Actions allowed** có ô lọc. Gõ `GetObject` để thấy S3 có bao nhiêu thao tác đọc object:

![Visual editor, ô lọc GetObject: nhóm Read hiện 16 thao tác GetObject, GetObjectAcl, GetObjectAttributes, GetObjectTagging, GetObjectVersion...; Effect có hai lựa chọn Allow và Deny]({{ site.baseurl }}/assets/images/post_228/console-02-filter-actions.jpg)

Chỉ tích chọn `GetObject`. Lọc tiếp `PutObject` rồi tích chọn `PutObject`, lọc `ListBucket` rồi tích chọn `ListBucket`. Xoá ô lọc, bạn thấy số thao tác đã chọn theo từng access level:

![Access level: List chọn 1 trên 18, Read 1 trên 68, Write 1 trên 58, Permissions management 27, Tagging 12. Phần Resources chọn Specific, có các dòng accesspoint, accesspointobject, bucket, object để thêm ARN]({{ site.baseurl }}/assets/images/post_228/console-03-access-level.jpg)

Phần **Resources** có hai lựa chọn:

| Lựa chọn | Nghĩa | Chọn gì trong lab |
|---|---|---|
| **All** | `"Resource": "*"`, mọi tài nguyên | Không. Đây là cách tạo ra policy quá rộng |
| **Specific** | Chỉ những ARN bạn liệt kê, theo từng **loại tài nguyên** mà các action đã chọn dùng tới | Chọn |

Vì đã chọn cả `ListBucket` (dùng loại *bucket*) và `GetObject`/`PutObject` (dùng loại *object*), console hiện dòng cho từng loại. Ô **Any in this account** / **Any** tương đương `*` cho loại đó.

Bấm **Add ARNs** ở dòng **bucket**, nhập tên bucket. Console tự ghép ARN:

![Hộp thoại Specify ARNs cho bucket: Resource bucket name là todo-attachments-lab, Resource ARN tự ghép thành arn:aws:s3:::todo-attachments-lab; có ô Any bucket name]({{ site.baseurl }}/assets/images/post_228/console-04-bucket-arn.jpg)

Ở dòng **object**, Add ARNs, chuyển sang tab **Text** và dán `arn:aws:s3:::todo-attachments-lab/uploads/*`. Tab Visual tách bucket và key theo dấu `/` đầu tiên nên nhập `uploads/*` vào đó dễ bị ghép sai.

Chuyển sang **JSON** để xem visual editor đã viết gì:

![JSON editor: một statement Sid VisualEditor0, Effect Allow, Action gồm s3:PutObject, s3:GetObject, s3:ListBucket, Resource gồm hai ARN của bucket và object]({{ site.baseurl }}/assets/images/post_228/console-05-json-generated.jpg)

Policy này **chạy được, nhưng chưa tốt**: ba action và hai ARN nằm chung một câu. IAM sẽ hiểu là "mỗi action trên bất kỳ ARN nào trong danh sách". Ta lại muốn thêm điều kiện `s3:prefix` chỉ cho `ListBucket`; nếu thêm vào câu chung này thì `GetObject` cũng bị gắn điều kiện đó, mà `GetObject` không có key `s3:prefix`, nên sẽ luôn bị từ chối.

Vậy nên xoá hết nội dung JSON, dán policy ở mục 4 vào (hai câu tách riêng). Bấm **Next**.

Trang **Review and create**:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Policy name** | Tên policy, duy nhất trong tài khoản. Không đổi được sau khi tạo | `TodoAttachmentsAccess` | Đặt tên nói rõ phạm vi: app + tài nguyên + mức quyền |
| **Description** | Mô tả. Không đổi được sau khi tạo | `Todo API - list, read, write objects in uploads folder of todo-attachments-lab` | Luôn viết. Chỉ được dùng chữ, số, khoảng trắng và `+=,.@-_`. Dấu `:` hay `/` sẽ bị báo *Invalid characters* |
| **Permissions defined in this policy** | Tóm tắt: service nào, access level nào, tài nguyên nào | Kiểm tra: S3, *Limited: List, Read, Write* | Thấy *Full access* hoặc *Permissions management* mà không chủ đích thì dừng lại |
| **Tags** | Nhãn key/value | `Project` = `aws-lab` | Luôn gắn tag dự án để tìm và dọn |

![Phần Permissions defined in this policy: Allow 1 trên 493 service, S3 với access level Limited: List, Read, Write, Resource Multiple]({{ site.baseurl }}/assets/images/post_228/console-06-policy-summary.jpg)

Bấm **Create policy**. Policy mới nằm trong danh sách cùng hơn 1.600 policy AWS managed:

![Danh sách Policies 1647 mục, thông báo Policy TodoAttachmentsAccess created; cột Type ghi AWS managed hoặc AWS managed - job function, cột Used as ghi Permissions policy hoặc None]({{ site.baseurl }}/assets/images/post_228/console-07-policies-list.jpg)

##### 6.2. Tạo group và gắn policy

**User groups → Create group**.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **User group name** | Tên group, duy nhất trong tài khoản | `todo-backend` | Đặt theo vai trò công việc, không theo tên người |
| **Add users to the group** | Thêm user có sẵn vào group | Để trống (chưa có user) | Khi đã có user |
| **Attach permissions policies** | Gắn managed policy vào group, tối đa 10 | Tìm `TodoAttachments`, tích chọn `TodoAttachmentsAccess` | Lọc theo **Type** = Customer managed để chỉ thấy policy của bạn |

![Attach permissions policies: ô tìm kiếm TodoAttachments, 1 kết quả TodoAttachmentsAccess loại Customer managed đã được tick, nút Create user group]({{ site.baseurl }}/assets/images/post_228/console-08-group-attach-policy.jpg)

Bấm **Create user group**.

##### 6.3. Tạo user và cho vào group

**Users → Create user**. Bước 1, **Specify user details**:

![Specify user details: User name binh; ô Provide user access to the AWS Management Console để trống; ghi chú access key có thể tạo sau khi tạo user]({{ site.baseurl }}/assets/images/post_228/console-09-user-details.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **User name** | Tên đăng nhập, tối đa 64 ký tự, duy nhất trong tài khoản. Không phân biệt hoa thường | `binh` | |
| **Provide user access to the AWS Management Console** | Tạo mật khẩu để user đăng nhập console | **Không chọn** | Chỉ khi thật sự cần một IAM user đăng nhập console. Với người thật, dùng Identity Center (Bài 2) |
| Khi chọn: **Console password** | Mật khẩu tự sinh hoặc tự nhập | | |
| Khi chọn: **Users must create a new password at next sign-in** | Bắt đổi mật khẩu lần đầu | | Nên chọn, để bạn không biết mật khẩu cuối cùng của họ |

Lab không tạo mật khẩu và không tạo access key: `binh` chỉ là một identity để ta học gắn quyền và mô phỏng. Tài khoản lab còn chặn hẳn việc tạo hai thứ này (guardrail trong permission set `ClaudeLab`).

Bước 2, **Set permissions**:

![Set permissions: ba lựa chọn Add user to group, Copy permissions, Attach policies directly; bảng User groups có todo-backend đã tick, cột Attached policies là TodoAttachmentsAccess]({{ site.baseurl }}/assets/images/post_228/console-10-user-permissions.jpg)

| Lựa chọn | Nghĩa là gì | Khi nào dùng |
|---|---|---|
| **Add user to group** | User nhận mọi quyền của group | **Mặc định nên chọn.** Đổi quyền cả team bằng một chỗ |
| **Copy permissions** | Sao chép group, managed policy và inline policy từ một user có sẵn | Thêm người giống hệt người cũ. Dễ sao chép luôn quyền thừa |
| **Attach policies directly** | Gắn policy thẳng vào user | Ngoại lệ, ngắn hạn. Khó quản lý khi nhiều user |

Phía dưới còn mục **Set permissions boundary**: một policy đặt **mức trần** quyền cho user. Bài 7 giải thích. Để trống.

Tick `todo-backend`, Next. Bước 3, **Review and create**:

![Review and create: User name binh, Console password type None, Require password reset No; Permissions summary: todo-backend loại Group, dùng làm Permissions group]({{ site.baseurl }}/assets/images/post_228/console-11-user-review.jpg)

Bấm **Create user**. Mở user `binh`, tab **Permissions**:

![Tab Permissions của binh: Permissions policies 1, TodoAttachmentsAccess loại Customer managed, Attached via Group todo-backend; nút Simulate; mục Permissions boundary (not set)]({{ site.baseurl }}/assets/images/post_228/console-12-user-permissions-tab.jpg)

Cột **Attached via** cho biết quyền đến từ đâu: gắn trực tiếp hay qua group nào. Khi debug `AccessDenied`, đây là chỗ đầu tiên cần xem.

##### 6.4. Kiểm tra quyền bằng Policy Simulator

Vào **IAM → Policy simulator** (nút **Simulate** trên trang user mở giao diện cũ, có nút chuyển sang giao diện mới). Simulator đánh giá policy **như AWS thật**, nhưng không gửi request nào tới S3. Bucket không cần tồn tại.

1. **Identities**: Add identity → chọn `binh`. Simulator tự nạp mọi policy của `binh`, gồm policy từ group, permissions boundary và cả SCP của Organizations nếu có.
2. **Add actions**: chọn service S3, tích chọn `GetObject`,
 `PutObject`, `DeleteObject`, `ListBucket`.
3. **Resource**: bấm vào ô Resource của từng dòng, chọn Specific, chọn loại tài nguyên và nhập ARN:
   - ba thao tác object: `arn:aws:s3:::todo-attachments-lab/uploads/a.png`
   - `ListBucket`: `arn:aws:s3:::todo-attachments-lab`
4. Bấm **Simulate**.

![Simulation results cho binh: GetObject Allowed (Explicit allow in 1 statement), DeleteObject Denied (Implicit deny due to no statement matching), PutObject Allowed, ListBucket Denied (Implicit deny)]({{ site.baseurl }}/assets/images/post_228/console-13-simulator-results.jpg)

`GetObject` và `PutObject` được phép. `DeleteObject` bị từ chối: không câu nào cho phép, nên **implicit deny**. `ListBucket` cũng bị từ chối, vì ta chưa cho simulator biết `prefix` là gì: request không có `s3:prefix`, điều kiện không khớp.

Bấm vào ô **Conditions** của dòng `ListBucket`, nhập `s3:prefix` = `uploads/`:

![Edit conditions cho s3:ListBucket: Condition key s3:prefix, Value uploads/]({{ site.baseurl }}/assets/images/post_228/console-14-simulator-condition.jpg)

Simulate lại:

![Kết quả mới: GetObject Allowed, DeleteObject Denied, PutObject Allowed, ListBucket Allowed với Explicit allow in 1 statement]({{ site.baseurl }}/assets/images/post_228/console-15-simulator-allowed.jpg)

Thử đổi prefix thành `private/`: `ListBucket` lại bị từ chối. Thử đổi resource sang bucket khác: mọi thứ đều bị từ chối. Đó chính là least privilege.

**Dọn phần console**: xoá theo thứ tự ngược với lúc tạo. User `binh` (Users → chọn → Delete; console tự gỡ khỏi group), group `todo-backend` (Delete; console tự gỡ policy), rồi policy `TodoAttachmentsAccess` (Policies → chọn → Actions → Delete).

#### 7. Lab bằng CLI

Lưu policy ở mục 4 thành file `todo-attachments-policy.json`, rồi:

```bash
export AWS_PROFILE=admin
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)

aws iam create-policy \
  --policy-name TodoAttachmentsAccess \
  --description "Todo API - list, read, write objects in uploads folder of todo-attachments-lab" \
  --policy-document file://todo-attachments-policy.json \
  --tags Key=Project,Value=aws-lab

aws iam create-group --group-name todo-backend
aws iam attach-group-policy --group-name todo-backend \
  --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/TodoAttachmentsAccess

aws iam create-user --user-name binh --tags Key=Project,Value=aws-lab
aws iam add-user-to-group --user-name binh --group-name todo-backend
```

`file://` báo cho CLI đọc nội dung từ file thay vì coi đường dẫn là chuỗi JSON. Thiếu nó là lỗi thường gặp nhất khi tạo policy bằng CLI.

<details markdown="1">
<summary>Output của các lệnh tạo</summary>

```
$ aws iam create-policy ...
{
    "Policy": {
        "PolicyName": "TodoAttachmentsAccess",
        "PolicyId": "ANPA53BZ5SBPVCOXXAWLE",
        "Arn": "arn:aws:iam::111122223333:policy/TodoAttachmentsAccess",
        "Path": "/",
        "DefaultVersionId": "v1",
        "AttachmentCount": 0,
        "PermissionsBoundaryUsageCount": 0,
        "IsAttachable": true,
        "CreateDate": "2026-12-08T01:32:47+00:00",
        "UpdateDate": "2026-12-08T01:32:47+00:00",
        "Tags": [
            {
                "Key": "Project",
                "Value": "aws-lab"
            }
        ]
    }
}

$ aws iam create-group --group-name todo-backend
{
    "Group": {
        "Path": "/",
        "GroupName": "todo-backend",
        "GroupId": "AGPA53BZ5SBPRPZYIM5FG",
        "Arn": "arn:aws:iam::111122223333:group/todo-backend",
        "CreateDate": "2026-12-08T01:32:48+00:00"
    }
}

$ aws iam attach-group-policy ...        # không in gì là thành công

$ aws iam create-user --user-name binh --tags Key=Project,Value=aws-lab
{
    "User": {
        "Path": "/",
        "UserName": "binh",
        "UserId": "AIDA53BZ5SBPR73BMNUJS",
        "Arn": "arn:aws:iam::111122223333:user/binh",
        "CreateDate": "2026-12-08T01:32:50+00:00",
        "Tags": [
            {
                "Key": "Project",
                "Value": "aws-lab"
            }
        ]
    }
}

$ aws iam add-user-to-group --user-name binh --group-name todo-backend   # không in gì
```
</details>

Vài điều đọc được từ output:

- `DefaultVersionId: v1`: managed policy có phiên bản. Sửa policy (`aws iam create-policy-version --set-as-default`) tạo `v2`, giữ tối đa 5 bản, quay lại bản cũ được.
- ID có tiền tố cho biết loại: `ANPA` là policy, `AGPA` là group, `AIDA` là user, `AROA` là role, `AKIA` là access key dài hạn, `ASIA` là access key tạm thời. Gặp `AKIA...` trong code hay log là dấu hiệu có key dài hạn bị lộ.
- `Path: /`: có thể tổ chức identity theo đường dẫn như `/team-a/`. Ít dùng.

Kiểm tra lại:

```bash
aws iam list-groups-for-user --user-name binh --query 'Groups[].GroupName'
aws iam list-attached-group-policies --group-name todo-backend
aws iam get-policy-version \
  --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/TodoAttachmentsAccess --version-id v1 \
  --query 'PolicyVersion.Document.Statement[].[Sid,Effect]' --output table
```
```
[
    "todo-backend"
]
{
    "AttachedPolicies": [
        {
            "PolicyName": "TodoAttachmentsAccess",
            "PolicyArn": "arn:aws:iam::111122223333:policy/TodoAttachmentsAccess"
        }
    ]
}
--------------------------------
|       GetPolicyVersion       |
+--------------------+---------+
|  ListUploadsFolder |  Allow  |
|  ReadWriteUploads  |  Allow  |
+--------------------+---------+
```

**Mô phỏng bằng CLI** với `simulate-principal-policy`, cùng logic như simulator trên console:

```bash
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::${ACCOUNT_ID}:user/binh \
  --action-names s3:GetObject s3:PutObject s3:DeleteObject \
  --resource-arns arn:aws:s3:::todo-attachments-lab/uploads/a.png \
  --query 'EvaluationResults[].[EvalActionName,EvalResourceName,EvalDecision]' --output table
```
```
----------------------------------------------------------------------------------------
|                                SimulatePrincipalPolicy                               |
+-----------------+---------------------------------------------------+----------------+
|  s3:GetObject   |  arn:aws:s3:::todo-attachments-lab/uploads/a.png  |  allowed       |
|  s3:PutObject   |  arn:aws:s3:::todo-attachments-lab/uploads/a.png  |  allowed       |
|  s3:DeleteObject|  arn:aws:s3:::todo-attachments-lab/uploads/a.png  |  implicitDeny  |
+-----------------+---------------------------------------------------+----------------+
```

<details markdown="1">
<summary>Thêm vài phép thử: thư mục khác, bucket khác, ListBucket có và không có prefix đúng</summary>

```bash
# Object ngoài uploads/, và object trong bucket khác
for r in arn:aws:s3:::todo-attachments-lab/private/b.png arn:aws:s3:::another-bucket/uploads/a.png; do
  aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::${ACCOUNT_ID}:user/binh \
    --action-names s3:GetObject --resource-arns $r \
    --query 'EvaluationResults[].[EvalActionName,EvalResourceName,EvalDecision]' --output text
done
```
```
s3:GetObject	arn:aws:s3:::todo-attachments-lab/private/b.png	implicitDeny
s3:GetObject	arn:aws:s3:::another-bucket/uploads/a.png	implicitDeny
```

```bash
# ListBucket với prefix uploads/ rồi private/
aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::${ACCOUNT_ID}:user/binh \
  --action-names s3:ListBucket --resource-arns arn:aws:s3:::todo-attachments-lab \
  --context-entries ContextKeyName=s3:prefix,ContextKeyValues=uploads/,ContextKeyType=string \
  --query 'EvaluationResults[].[EvalActionName,EvalDecision,MatchedStatements[0].SourcePolicyId]' --output table

aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::${ACCOUNT_ID}:user/binh \
  --action-names s3:ListBucket --resource-arns arn:aws:s3:::todo-attachments-lab \
  --context-entries ContextKeyName=s3:prefix,ContextKeyValues=private/,ContextKeyType=string \
  --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output table
```
```
-------------------------------------------------------
|               SimulatePrincipalPolicy               |
+----------------+----------+-------------------------+
|  s3:ListBucket |  allowed |  TodoAttachmentsAccess  |
+----------------+----------+-------------------------+
-----------------------------------
|     SimulatePrincipalPolicy     |
+----------------+----------------+
|  s3:ListBucket |  implicitDeny  |
+----------------+----------------+
```

```bash
# Câu nào trong policy đã cho phép GetObject?
aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::${ACCOUNT_ID}:user/binh \
  --action-names s3:GetObject --resource-arns arn:aws:s3:::todo-attachments-lab/uploads/a.png \
  --query 'EvaluationResults[0].MatchedStatements[0]'
```
```
{
    "SourcePolicyId": "TodoAttachmentsAccess",
    "SourcePolicyType": "IAM Policy",
    "StartPosition": {
        "Line": 12,
        "Column": 6
    },
    "EndPosition": {
        "Line": 18,
        "Column": 6
    }
}
```

`MatchedStatements` chỉ ra đúng dòng 12–18 của policy, tức câu `ReadWriteUploads`. Khi một policy dài vài trăm dòng, đây là cách nhanh nhất để biết câu nào đang cho phép (hoặc chặn) một thao tác.
</details>

**Dọn bằng CLI.** IAM không cho xoá thứ đang được dùng. Thử xoá group trước:

```bash
aws iam delete-group --group-name todo-backend
```
```
An error occurred (DeleteConflict) when calling the DeleteGroup operation: Cannot delete entity, must remove users from group first.
```

Console tự làm các bước gỡ cho bạn; CLI thì không. Thứ tự đúng là ngược với lúc tạo:

```bash
aws iam remove-user-from-group --user-name binh --group-name todo-backend
aws iam delete-user --user-name binh
aws iam detach-group-policy --group-name todo-backend \
  --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/TodoAttachmentsAccess
aws iam delete-group --group-name todo-backend
aws iam delete-policy --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/TodoAttachmentsAccess
```

Nếu user có mật khẩu, access key, MFA hay inline policy, phải xoá từng thứ đó trước `delete-user`. Đây là lý do Terraform dễ chịu hơn: nó biết thứ tự.

#### 8. Lab bằng Terraform

Tạo thư mục `~/aws-todo/infra/05-iam-basics`, chép `versions.tf` và `providers.tf` từ `00-budget` (Bài 3).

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

variable "bucket_name" {
  description = "Bucket chứa file đính kèm của todo (sẽ tạo thật ở Bài 23)"
  type        = string
  default     = "todo-attachments-lab"
}

variable "developers" {
  description = "Danh sách user thuộc nhóm todo-backend"
  type        = list(string)
  default     = ["binh"]
}
```

`main.tf`:

```hcl
# 1. Nội dung policy, viết bằng HCL thay vì JSON thô.
data "aws_iam_policy_document" "todo_attachments" {
  statement {
    sid       = "ListUploadsFolder"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${var.bucket_name}"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["uploads/*"]
    }
  }

  statement {
    sid       = "ReadWriteUploads"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["arn:aws:s3:::${var.bucket_name}/uploads/*"]
  }
}

# 2. Customer managed policy.
resource "aws_iam_policy" "todo_attachments" {
  name        = "TodoAttachmentsAccess"
  description = "Todo API - list, read, write objects in uploads folder of ${var.bucket_name}"
  policy      = data.aws_iam_policy_document.todo_attachments.json
}

# 3. Group và gắn policy vào group.
resource "aws_iam_group" "backend" {
  name = "todo-backend"
}

resource "aws_iam_group_policy_attachment" "backend_attachments" {
  group      = aws_iam_group.backend.name
  policy_arn = aws_iam_policy.todo_attachments.arn
}

# 4. User (không password, không access key) và cho vào group.
resource "aws_iam_user" "dev" {
  for_each = toset(var.developers)
  name     = each.value
}

resource "aws_iam_user_group_membership" "dev" {
  for_each = aws_iam_user.dev
  user     = each.value.name
  groups   = [aws_iam_group.backend.name]
}
```

`outputs.tf`:

```hcl
output "policy_arn" {
  value = aws_iam_policy.todo_attachments.arn
}

output "policy_json" {
  value = data.aws_iam_policy_document.todo_attachments.json
}

output "user_arns" {
  value = { for k, u in aws_iam_user.dev : k => u.arn }
}
```

Giải thích những chỗ mới:

| Khối | Là gì | Vì sao dùng |
|---|---|---|
| `data "aws_iam_policy_document"` | Data source sinh JSON policy từ HCL. Không tạo gì trên AWS | Dùng được biến (`${var.bucket_name}`), Terraform kiểm tra cú pháp, không lo thiếu dấu phẩy. Cách khác: `jsonencode({...})` hoặc `file("policy.json")` |
| `aws_iam_policy` | Customer managed policy | `policy` nhận chuỗi JSON |
| `aws_iam_group_policy_attachment` | Gắn **một** policy vào **một** group | Tách riêng để thêm, bớt policy không đụng tới group |
| `aws_iam_user` với `for_each` | Tạo một user cho mỗi tên trong danh sách | Thêm người vào team = thêm một tên vào biến |
| `aws_iam_user_group_membership` | Cho một user vào các group | Có resource khác là `aws_iam_group_membership`, nhưng nó **quản lý toàn bộ** thành viên của group và sẽ gỡ những user không có trong code. Dùng `user_group_membership` an toàn hơn |

Chạy:

```bash
terraform init
terraform plan -out=tfplan
```

<details markdown="1">
<summary>Output của terraform plan</summary>

```
data.aws_iam_policy_document.todo_attachments: Reading...
data.aws_iam_policy_document.todo_attachments: Read complete after 0s [id=19787316]

Terraform used the selected providers to generate the following execution
plan. Resource actions are indicated with the following symbols:
  + create

Terraform will perform the following actions:

  # aws_iam_group.backend will be created
  + resource "aws_iam_group" "backend" {
      + arn       = (known after apply)
      + id        = (known after apply)
      + name      = "todo-backend"
      + path      = "/"
      + unique_id = (known after apply)
    }

  # aws_iam_group_policy_attachment.backend_attachments will be created
  + resource "aws_iam_group_policy_attachment" "backend_attachments" {
      + group      = "todo-backend"
      + id         = (known after apply)
      + policy_arn = (known after apply)
    }

  # aws_iam_policy.todo_attachments will be created
  + resource "aws_iam_policy" "todo_attachments" {
      + arn              = (known after apply)
      + attachment_count = (known after apply)
      + description      = "Todo API - list, read, write objects in uploads folder of todo-attachments-lab"
      + id               = (known after apply)
      + name             = "TodoAttachmentsAccess"
      + name_prefix      = (known after apply)
      + path             = "/"
      + policy           = jsonencode(
            {
              + Statement = [
                  + {
                      + Action    = "s3:ListBucket"
                      + Condition = {
                          + StringLike = {
                              + "s3:prefix" = "uploads/*"
                            }
                        }
                      + Effect    = "Allow"
                      + Resource  = "arn:aws:s3:::todo-attachments-lab"
                      + Sid       = "ListUploadsFolder"
                    },
                  + {
                      + Action   = [
                          + "s3:PutObject",
                          + "s3:GetObject",
                        ]
                      + Effect   = "Allow"
                      + Resource = "arn:aws:s3:::todo-attachments-lab/uploads/*"
                      + Sid      = "ReadWriteUploads"
                    },
                ]
              + Version   = "2012-10-17"
            }
        )
      + policy_id        = (known after apply)
      + tags_all         = {
          + "ManagedBy" = "terraform"
          + "Project"   = "aws-lab"
        }
    }

  # aws_iam_user.dev["binh"] will be created
  + resource "aws_iam_user" "dev" {
      + arn           = (known after apply)
      + force_destroy = false
      + id            = (known after apply)
      + name          = "binh"
      + path          = "/"
      + tags_all      = {
          + "ManagedBy" = "terraform"
          + "Project"   = "aws-lab"
        }
      + unique_id     = (known after apply)
    }

  # aws_iam_user_group_membership.dev["binh"] will be created
  + resource "aws_iam_user_group_membership" "dev" {
      + groups = [
          + "todo-backend",
        ]
      + id     = (known after apply)
      + user   = "binh"
    }

Plan: 5 to add, 0 to change, 0 to destroy.
```
</details>

Trong plan, policy được in dưới dạng `jsonencode(...)` để dễ đọc. Thứ tự action bị đảo (`PutObject` trước `GetObject`): data source sắp xếp lại, không ảnh hưởng gì. `force_destroy = false` trên user nghĩa là Terraform sẽ **không** xoá user nếu user có thứ tạo ngoài Terraform (mật khẩu, access key, MFA); đặt `true` nếu muốn xoá bất chấp.

```bash
terraform apply tfplan
```
```
aws_iam_group.backend: Creating...
aws_iam_user.dev["binh"]: Creating...
aws_iam_policy.todo_attachments: Creating...
aws_iam_user.dev["binh"]: Creation complete after 1s [id=binh]
aws_iam_group.backend: Creation complete after 2s [id=todo-backend]
aws_iam_user_group_membership.dev["binh"]: Creating...
aws_iam_policy.todo_attachments: Creation complete after 2s [id=arn:aws:iam::111122223333:policy/TodoAttachmentsAccess]
aws_iam_group_policy_attachment.backend_attachments: Creating...
aws_iam_user_group_membership.dev["binh"]: Creation complete after 0s [id=terraform-FmnB1mUdLbvQDvfdIlvjUGcCOD]
aws_iam_group_policy_attachment.backend_attachments: Creation complete after 0s [id=todo-backend-20261208013408037900000001]

Apply complete! Resources: 5 added, 0 changed, 0 destroyed.

Outputs:

policy_arn = "arn:aws:iam::111122223333:policy/TodoAttachmentsAccess"
user_arns = {
  "binh" = "arn:aws:iam::111122223333:user/binh"
}
```

Để ý thứ tự: group, user và policy được tạo **song song** vì không phụ thuộc nhau. Membership chờ user và group; attachment chờ group và policy. Terraform tự suy ra thứ tự từ các tham chiếu như `aws_iam_group.backend.name`.

Kiểm tra bằng simulator như ở mục 7:

```bash
aws iam simulate-principal-policy \
  --policy-source-arn $(terraform output -json user_arns | jq -r .binh) \
  --action-names s3:GetObject s3:PutObject s3:DeleteObject \
  --resource-arns arn:aws:s3:::todo-attachments-lab/uploads/a.png \
  --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text
```
```
s3:GetObject	allowed
s3:PutObject	allowed
s3:DeleteObject	implicitDeny
```

Thêm một thành viên mới cho team chỉ là thêm một tên:

```bash
terraform plan -var 'developers=["binh","an"]'
```
```
  # aws_iam_user.dev["an"] will be created
  # aws_iam_user_group_membership.dev["an"] will be created
Plan: 2 to add, 0 to change, 0 to destroy.
```

Không apply. Dọn:

```bash
terraform destroy
```
```
aws_iam_group_policy_attachment.backend_attachments: Destroying... [id=todo-backend-20261208013408037900000001]
aws_iam_user_group_membership.dev["binh"]: Destroying... [id=terraform-FmnB1mUdLbvQDvfdIlvjUGcCOD]
aws_iam_user_group_membership.dev["binh"]: Destruction complete after 1s
aws_iam_user.dev["binh"]: Destroying... [id=binh]
aws_iam_group_policy_attachment.backend_attachments: Destruction complete after 1s
aws_iam_group.backend: Destroying... [id=todo-backend]
aws_iam_policy.todo_attachments: Destroying... [id=arn:aws:iam::111122223333:policy/TodoAttachmentsAccess]
aws_iam_group.backend: Destruction complete after 0s
aws_iam_user.dev["binh"]: Destruction complete after 0s
aws_iam_policy.todo_attachments: Destruction complete after 1s
Destroy complete! Resources: 5 destroyed.
```

Terraform tự gỡ membership và attachment trước, rồi mới xoá user, group, policy. Đúng thứ tự mà ở mục 7 ta phải tự nhớ.

#### 9. Access key, mật khẩu và các công cụ giữ quyền gọn gàng

Lab không tạo access key, nhưng bạn cần biết về nó vì đề thi hỏi nhiều.

**Access key** gồm *Access key ID* (`AKIA...`) và *Secret access key*. Secret chỉ hiện **một lần** lúc tạo. Mỗi IAM user có tối đa **2 key**, để xoay vòng: tạo key mới, đổi ứng dụng sang key mới, vô hiệu hoá key cũ, chờ xem có gì hỏng không, rồi xoá.

Thứ tự ưu tiên khi một chương trình cần gọi AWS:

1. Chạy **trong** AWS (EC2, ECS, Lambda): dùng **IAM role**. Không bao giờ dùng access key (Bài 6).
2. Chạy trong CI như GitHub Actions: dùng **OIDC** để đổi token CI lấy role tạm thời (Bài 49).
3. Máy chủ **ngoài** AWS (on-premises): dùng **IAM Roles Anywhere** với chứng chỉ X.509 nếu được.
4. Developer trên laptop: **IAM Identity Center** + `aws sso login` (Bài 3).
5. Chỉ khi không còn cách nào: access key của IAM user, quyền thật hẹp, xoay vòng định kỳ, không bao giờ commit vào Git.

Các công cụ giúp giữ quyền gọn:

| Công cụ | Ở đâu | Cho biết gì |
|---|---|---|
| **Password policy** | IAM → Account settings | Độ dài, độ phức tạp, thời hạn mật khẩu của IAM user |
| **MFA cho IAM user** | User → Security credentials | Gắn thiết bị MFA. Kết hợp condition `aws:MultiFactorAuthPresent` để bắt buộc MFA cho thao tác nhạy cảm |
| **Credential report** | IAM → Credential report | File CSV mọi user: có mật khẩu không, MFA chưa, key bao nhiêu tuổi, lần dùng cuối |
| **Last accessed** (Access Advisor) | Tab **Last Accessed** của user, group, role | Service nào được cấp quyền nhưng lâu rồi không dùng. Gỡ quyền đó đi |
| **Generate policy** | Trang user, mục *Generate policy based on CloudTrail events* | IAM Access Analyzer đọc CloudTrail, sinh policy chỉ gồm những gì identity thực sự đã gọi |
| **Policy Simulator** | IAM → Policy simulator | Thử quyền mà không gửi request thật, như ta vừa làm |

#### Dọn tài nguyên

- Console: đã xoá user, group, policy ở cuối mục 6.
- CLI: đã xoá theo đúng thứ tự ở cuối mục 7.
- Terraform: đã `terraform destroy` ở mục 8.

Kiểm tra nhanh, cả ba lệnh đều phải in danh sách rỗng:

```bash
aws iam list-users --query 'Users[].UserName'
aws iam list-groups --query 'Groups[].GroupName'
aws iam list-policies --scope Local --query 'Policies[].PolicyName'
```

IAM miễn phí nên quên dọn không tốn tiền, nhưng một IAM user thừa có quyền là một cửa sau. Tập thói quen dọn từ bây giờ.

#### Tóm tắt

- IAM trả lời bốn câu hỏi cho mỗi request: **ai**, **làm gì**, **trên tài nguyên nào**, **điều kiện gì**. Mặc định từ chối; Allow mở ra; Deny rõ ràng luôn thắng.
- Con người dùng Identity Center, ứng dụng dùng role. IAM user chỉ còn cho trường hợp đặc biệt. Gắn quyền qua **group**, không gắn thẳng vào user.
- Một statement gồm `Effect`, `Action`, `Resource`, và tuỳ chọn `Condition`. `Principal` chỉ có trong resource-based policy.
- Với S3, thao tác trên bucket (`ListBucket`) và trên object (`GetObject`) cần hai ARN khác nhau. Nhầm chỗ này là `AccessDenied`.
- Ưu tiên **customer managed policy**: tái sử dụng, có phiên bản. Inline cho quyền gắn chặt với một identity. AWS managed để bắt đầu nhanh nhưng thường rộng.
- Kiểm tra quyền bằng **Policy Simulator** (console hoặc `simulate-principal-policy`) trước khi đưa vào dùng thật.

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "nhiều developer cần cùng một bộ quyền, dễ quản lý khi người vào, người ra" | **IAM group** + managed policy gắn vào group |
| "cấp quyền tối thiểu cần thiết" | **Least privilege**: liệt kê action và ARN cụ thể, không dùng `*` |
| "ứng dụng trên EC2 cần gọi DynamoDB" | **IAM role**, không phải IAM user + access key |
| "policy dùng lại cho nhiều user, cần quản lý phiên bản" | **Customer managed policy** |
| "quyền chỉ dành cho đúng một user, xoá user thì quyền mất theo" | **Inline policy** |
| "chỉ cho phép thao tác khi đã đăng nhập bằng MFA" | Condition `aws:MultiFactorAuthPresent` = `true` |
| "chỉ cho phép truy cập từ dải IP văn phòng" | Condition `aws:SourceIp` với `IpAddress` |
| "tìm quyền đã cấp nhưng không dùng" | **IAM Access Advisor** (last accessed), **IAM Access Analyzer** |
| "kiểm tra một policy cho phép gì mà không tác động tài nguyên thật" | **IAM Policy Simulator** |
| "liệt kê mọi user, trạng thái MFA, tuổi access key để audit" | **Credential report** |
| "cho một group truy cập bucket qua bucket policy" | **Không được**: group không phải principal. Gắn policy vào group, hoặc dùng role |

#### Câu hỏi ôn tập

**Câu 1.** Một policy có câu sau, gắn vào user `minh`:

```json
{ "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::reports/*" }
```

`minh` chạy `aws s3 ls s3://reports/` và nhận `AccessDenied`. Vì sao?

- A. Thiếu `Version` trong policy.
- B. `s3:ListBucket` là thao tác trên bucket, Resource phải là `arn:aws:s3:::reports`, không có `/*`.
- C. Phải dùng `s3:*` mới liệt kê được.
- D. User cần thêm mật khẩu console.

<details markdown="1">
<summary>Đáp án</summary>

**B.** ARN `reports/*` là các object, không bao giờ khớp với thao tác trên bucket. Sửa Resource thành `arn:aws:s3:::reports`. A không gây lỗi này. C cấp thừa quyền. D không liên quan tới CLI.
</details>

**Câu 2.** Công ty có 30 developer dùng IAM user. Cứ có người vào, người ra là quản trị viên phải gắn, gỡ năm sáu policy cho từng người, hay bị sót. Cách nào giảm công việc này nhiều nhất?

- A. Gắn `AdministratorAccess` cho mọi người để khỏi phải gắn từng policy.
- B. Tạo IAM group theo vai trò, gắn policy vào group, chỉ thêm hoặc gỡ user khỏi group.
- C. Dùng chung một IAM user cho cả team.
- D. Viết inline policy cho từng user.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Quyền nằm ở group, người vào ra chỉ đổi thành viên. A vi phạm least privilege. C mất khả năng biết ai làm gì trong CloudTrail. D làm việc quản lý còn nặng hơn. (Về lâu dài, chuyển sang IAM Identity Center còn tốt hơn nữa.)
</details>

**Câu 3.** Bạn cần cho một user quyền tắt và bật các máy EC2, nhưng **chỉ khi** đã đăng nhập bằng MFA. Policy nên có gì?

- A. `Action` là `ec2:*`.
- B. `Allow` `ec2:StopInstances`, `ec2:StartInstances` với `Condition` `"Bool": {"aws:MultiFactorAuthPresent": "true"}`.
- C. Một trường `Principal` trỏ tới thiết bị MFA.
- D. Bật password policy yêu cầu MFA.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Condition key global `aws:MultiFactorAuthPresent` chỉ đúng khi credential được cấp sau khi xác thực MFA. A cấp thừa và không có điều kiện. C sai: policy gắn vào identity không có `Principal`, và MFA không phải principal. D: password policy không có tuỳ chọn bắt buộc MFA cho thao tác API.
</details>

**Câu 4.** Một team muốn dùng lại cùng một policy cho 5 group khác nhau, và cần quay lại bản trước nếu lần sửa policy gây lỗi. Nên dùng loại policy nào?

- A. Inline policy trong từng group.
- B. AWS managed policy.
- C. Customer managed policy.
- D. Bucket policy.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Customer managed policy gắn được vào nhiều identity và lưu tới 5 phiên bản, đổi bản mặc định để quay lại. A phải sửa 5 nơi và không có phiên bản. B bạn không sửa được. D là resource-based policy, gắn vào bucket chứ không vào group.
</details>

**Câu 5.** Một developer thấy đoạn sau trong log ứng dụng chạy trên EC2: `AKIAIOSFODNN7EXAMPLE`. Điều này nói lên gì, và nên làm gì?

- A. Đây là ID của máy EC2, không có gì đáng lo.
- B. Đây là access key **dài hạn** của một IAM user, đang được dùng trên máy. Nên chuyển ứng dụng sang IAM role, rồi vô hiệu hoá và xoá key.
- C. Đây là credential tạm thời của role, tự hết hạn.
- D. Đây là ID của một policy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Tiền tố `AKIA` là access key dài hạn. Credential tạm thời của role bắt đầu bằng `ASIA` (C sai). Policy có ID bắt đầu bằng `ANPA` (D sai). Key dài hạn trên máy và trong log là rủi ro lộ; role cấp credential tạm thời tự xoay vòng.
</details>

Bài tiếp theo nói về **IAM role**: cách todo API chạy trên EC2 nhận quyền mà không cần một access key nào.
