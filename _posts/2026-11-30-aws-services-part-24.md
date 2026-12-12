---
layout: post
title:  "247. AWS cho backend developer (Bài 24: S3 phần 2: Block Public Access, bucket policy, mã hoá, presigned URL, CORS)."
date:   2026-11-30 11:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, S3, Bucket Policy, Presigned URL, CORS, KMS, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 24
---
Ở Bài 23, bucket của todo app được tạo với cấu hình mặc định, và lần thử cuối cho thấy một người lạ gọi thẳng URL của object thì nhận **403 Access Denied**. Đó là điều ta muốn: hoá đơn và ảnh chụp của người dùng không được để ai cũng xem được. Nhưng nó cũng đặt ra câu hỏi: nếu bucket đóng kín như vậy, thì **chính người dùng** của todo app làm sao tải file lên và xem lại file của họ?

Có hai cách làm mà người mới hay nghĩ tới, và cả hai đều có vấn đề. Cách thứ nhất là mở bucket cho công khai. Như vậy, ai đoán được URL cũng tải được file của người khác, và đây chính là nguyên nhân của rất nhiều vụ lộ dữ liệu trên S3. Cách thứ hai là cho file đi qua API: trình duyệt gửi file tới API, API ghi file vào S3, và khi đọc thì ngược lại. Cách này an toàn, nhưng mọi byte của mọi file đều phải đi qua máy chạy API, làm tốn băng thông, tốn bộ nhớ, và giới hạn kích thước file theo sức chịu của API.

Bài này làm theo cách thứ ba, cách mà phần lớn ứng dụng thật dùng: bucket **vẫn đóng kín**, còn API cấp cho trình duyệt một **presigned URL**. Đó là một đường link có chữ ký, chỉ dùng được cho đúng một file, đúng một thao tác, trong vài phút. Trình duyệt dùng link này để gửi file **thẳng lên S3**, không đi qua API. Để làm được, ta cần hiểu các lớp bảo vệ của S3: Block Public Access, bucket policy, IAM policy, mã hoá và CORS. Bài này đi qua từng lớp, rồi thêm API đính kèm file vào todo app.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu S3 quyết định cho phép hay từ chối một request dựa trên những gì; thấy Block Public Access chặn một bucket policy công khai; viết bucket policy bắt buộc dùng HTTPS; so sánh các kiểu mã hoá SSE-S3, SSE-KMS, DSSE-KMS, SSE-C; thêm API tải file bằng presigned URL vào todo app và thử nó bằng curl lẫn trình duyệt; cấu hình CORS; làm lại tất cả bằng Terraform, kèm IAM policy quyền tối thiểu cho app.
> - **Thời gian:** khoảng 60 phút.
> - **Chi phí:** gần như **0**. Dùng lại bucket Terraform của Bài 23; khoá KMS dùng trong bài là khoá do AWS quản lý (`aws/s3`), không mất phí lưu khoá, chỉ tính vài request.
> - **Cần có:** bucket `todo-tf-files-...` và stack `infra/s3` từ Bài 23; Python 3 và `pip` để cài boto3.
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật). Đề rất hay hỏi: chặn truy cập công khai, bắt buộc HTTPS hay mã hoá bằng bucket policy, chọn SSE-S3 hay SSE-KMS, cho người dùng tải file lên mà không cấp quyền AWS (presigned URL), và lỗi CORS khi web gọi S3.

> **Thuật ngữ trong bài**
> - **Bucket policy**: một policy JSON gắn vào bucket (resource-based policy), nói ai được làm gì với bucket và các object trong đó.
> - **Block Public Access (BPA)**: bốn công tắc chặn mọi cách làm bucket hay object thành công khai, đặt được ở mức bucket hoặc cả tài khoản.
> - **SSE** (Server-Side Encryption): S3 mã hoá object trước khi ghi xuống đĩa và giải mã khi đọc ra.
> - **KMS** (Key Management Service): dịch vụ quản lý khoá mã hoá của AWS. Mỗi lần dùng khoá đều được ghi vào CloudTrail.
> - **Presigned URL**: URL có chữ ký số, cho phép người cầm nó thực hiện **một** thao tác (GET hay PUT) trên **một** object, trong thời gian giới hạn, bằng quyền của người đã ký.
> - **CORS** (Cross-Origin Resource Sharing): cơ chế của trình duyệt. Trang web ở domain A muốn gọi tới domain B thì domain B phải trả về header cho phép.
> - **Preflight**: request `OPTIONS` mà trình duyệt tự gửi trước để hỏi domain B có cho phép hay không.

#### 1. Ai được làm gì với bucket

Trước khi sửa cấu hình, cần biết S3 dựa vào đâu để quyết định một request được phép hay bị từ chối. Nếu không nắm phần này, bạn sẽ thấy các lớp bảo vệ của S3 chồng chéo và khó hiểu. Thực ra chúng chỉ là vài lớp kiểm tra nối tiếp nhau.

##### 1.1. Các lớp kiểm tra

Khi một request tới S3, nó phải đi qua các lớp sau. Chỉ cần một lớp từ chối là request bị từ chối:

| Lớp | Đặt ở đâu | Nói gì | Bài |
|---|---|---|---|
| **Block Public Access** | Bucket và/hoặc tài khoản | "Không bao giờ cho công khai", bất kể policy nói gì | Mục 2 |
| **Bucket policy** | Gắn vào bucket | Ai (kể cả tài khoản khác, hay mọi người) được làm gì với bucket này | Mục 3 |
| **IAM policy** | Gắn vào user, role | Danh tính này được làm gì với những bucket nào | Bài 5, mục 7 |
| **ACL** | Từng bucket, object | Cơ chế cũ. Bucket mới tắt sẵn (Bucket owner enforced), không cần quan tâm | Bài 23 |
| **Khoá KMS** | Key policy của khoá | Nếu object mã hoá bằng SSE-KMS, người đọc còn cần quyền dùng khoá | Mục 4 |

##### 1.2. Quy tắc cho phép và từ chối

Cách S3 (và IAM nói chung) kết hợp các policy theo ba quy tắc. Đây là phần đề thi rất hay hỏi:

1. Mặc định là **từ chối** (implicit deny). Không có policy nào cho phép thì request bị từ chối. Đó là lý do người lạ nhận 403 ở cuối Bài 23.
2. Một câu **Deny** rõ ràng (explicit deny) ở bất kỳ policy nào thì **thắng mọi câu Allow**. Mục 3 dùng quy tắc này để chặn HTTP.
3. Nếu người gọi **cùng tài khoản** với bucket, chỉ cần IAM policy **hoặc** bucket policy cho phép là đủ. Nếu người gọi ở **tài khoản khác**, cần **cả hai** cùng cho phép: bucket policy mở cửa cho tài khoản đó, và IAM policy bên tài khoản kia cho danh tính đó dùng.

Vì vậy, trong cùng một tài khoản, cách đơn giản nhất là cấp quyền bằng IAM policy cho role của app (mục 7), còn bucket policy dùng để đặt những luật áp cho **mọi người**, như bắt buộc HTTPS.

#### 2. Block Public Access

S3 có nhiều đường làm một object thành công khai: ACL, bucket policy có `"Principal": "*"`, access point... Trong quá khứ, rất nhiều vụ lộ dữ liệu xảy ra vì ai đó vô tình mở một trong các đường này. **Block Public Access** là cái khoá chung đặt lên trên: khi bật, mọi đường công khai đều bị chặn, dù policy viết gì.

##### 2.1. Bốn công tắc

Trên trang bucket, tab **Permissions**, mục **Block public access (bucket settings)** hiện trạng thái của bốn công tắc. Bucket tạo mới bật cả bốn:

![Block public access: Block all public access On, bốn công tắc đều được chọn]({{ site.baseurl }}/assets/images/post_247/console-01-bpa.jpg)

Bốn công tắc chia làm hai cặp. Cặp đầu xử lý ACL, cặp sau xử lý policy. Trong mỗi cặp, một công tắc chặn **tạo mới**, một công tắc **bỏ qua** những gì đã có:

| Công tắc | Nghĩa là gì | Để thế nào | Khi nào tắt |
|---|---|---|---|
| **BlockPublicAcls** | Từ chối request đặt ACL công khai mới | Bật | Gần như không bao giờ, vì ACL đã tắt |
| **IgnorePublicAcls** | Bỏ qua mọi ACL công khai đang có | Bật | Như trên |
| **BlockPublicPolicy** | Từ chối việc đặt bucket policy có cho công khai | Bật | Khi bucket thật sự phải cho cả internet đọc trực tiếp, ví dụ website tĩnh không dùng CloudFront |
| **RestrictPublicBuckets** | Nếu policy đang có cho công khai, chỉ cho các dịch vụ AWS và chính tài khoản đó truy cập | Bật | Như trên |

BPA còn đặt được ở **mức tài khoản** (trang **Block Public Access settings for this account** của S3, hay lệnh `aws s3control put-public-access-block`). Khi bật ở mức tài khoản, không bucket nào trong tài khoản có thể công khai, kể cả khi ai đó tắt BPA ở bucket. Tài khoản lab chưa đặt ở mức này:

```bash
aws s3control get-public-access-block --account-id $ACC
```

```
aws: [ERROR]: An error occurred (NoSuchPublicAccessBlockConfiguration) when calling the GetPublicAccessBlock operation: The public access block configuration was not found
```

Với tài khoản production không có website tĩnh nào phục vụ thẳng từ S3, bật BPA ở mức tài khoản là một việc nên làm sớm. Bài 26 sẽ cho thấy website tĩnh cũng không cần bucket công khai, vì CloudFront đọc bucket bằng quyền riêng.

##### 2.2. Thử đặt một policy công khai

Để thấy BPA hoạt động, hãy thử điều mà ai đó có thể vô tình làm: đặt một bucket policy cho **mọi người** (`"Principal": "*"`) đọc các object dưới prefix `public/`. Biến `T` là tên bucket Terraform của Bài 23:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
ACC=$(aws sts get-caller-identity --query Account --output text)
T=todo-tf-files-${ACC}-ap-southeast-1-an

cat > public-read.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "PublicRead",
    "Effect": "Allow",
    "Principal": "*",
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::$T/public/*"
  }]
}
EOF
aws s3api put-bucket-policy --bucket $T --policy file://public-read.json
```

```
aws: [ERROR]: An error occurred (AccessDenied) when calling the PutBucketPolicy operation: User: arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_.../... is not authorized to perform: s3:PutBucketPolicy on resource: "arn:aws:s3:::todo-tf-files-111122223333-ap-southeast-1-an" because public policies are prevented by the BlockPublicPolicy setting in S3 Block Public Access.
```

Dù role của tôi có toàn quyền quản trị, S3 vẫn từ chối, và thông báo lỗi nói rõ lý do: công tắc `BlockPublicPolicy` đang bật. Policy công khai không bao giờ được lưu, nên không có khoảnh khắc nào bucket bị mở.

#### 3. Bucket policy: bắt buộc HTTPS

Bucket policy không chỉ dùng để mở quyền, mà còn rất hay được dùng để **đặt luật** cho mọi request. Ví dụ phổ biến nhất là từ chối mọi request không mã hoá trên đường truyền. Mặc định, S3 nhận cả HTTP lẫn HTTPS; với dữ liệu của người dùng, ta chỉ muốn HTTPS.

##### 3.1. Viết policy

Policy dưới đây có một câu **Deny** cho mọi người (`"Principal": "*"`), mọi thao tác (`s3:*`), trên cả bucket lẫn các object, **khi** điều kiện `aws:SecureTransport` là `false`, tức request đi bằng HTTP thường. Vì đây là câu Deny chứ không phải Allow, nó không làm bucket công khai, và BPA cho phép đặt:

```bash
cat > tls-only.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "DenyInsecureTransport",
    "Effect": "Deny",
    "Principal": "*",
    "Action": "s3:*",
    "Resource": ["arn:aws:s3:::$T", "arn:aws:s3:::$T/*"],
    "Condition": {"Bool": {"aws:SecureTransport": "false"}}
  }]
}
EOF
```

Mỗi phần của policy có vai trò riêng:

| Phần | Giá trị | Ý nghĩa |
|---|---|---|
| `Effect` | `Deny` | Câu từ chối rõ ràng, thắng mọi câu Allow ở mọi policy khác |
| `Principal` | `*` | Áp cho mọi người, kể cả admin và các dịch vụ AWS |
| `Action` | `s3:*` | Mọi thao tác |
| `Resource` | ARN bucket và ARN `bucket/*` | Cần cả hai: thao tác với bucket (như `ListBucket`) dùng ARN bucket, thao tác với object (như `GetObject`) dùng ARN có `/*` |
| `Condition` | `aws:SecureTransport = false` | Chỉ từ chối khi request **không** đi qua HTTPS |

##### 3.2. Thử trước và sau

CLI mặc định dùng HTTPS. Tham số `--endpoint-url http://...` ép CLI gửi request bằng HTTP thường, để thử điều kiện. Lệnh đầu chạy **trước** khi đặt policy, lệnh sau chạy **sau** khi đặt:

```bash
aws s3 ls s3://$T/docs/ --endpoint-url http://s3.ap-southeast-1.amazonaws.com
aws s3api put-bucket-policy --bucket $T --policy file://tls-only.json
aws s3api get-bucket-policy-status --bucket $T
aws s3 ls s3://$T/docs/ --endpoint-url http://s3.ap-southeast-1.amazonaws.com
aws s3 ls s3://$T/docs/
```

```
2026-12-12 17:13:51         39 README.txt
{
    "PolicyStatus": {
        "IsPublic": false
    }
}

aws: [ERROR]: An error occurred (AccessDenied) when calling the ListObjectsV2 operation: User: arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_.../... is not authorized to perform: s3:ListBucket on resource: "arn:aws:s3:::todo-tf-files-111122223333-ap-southeast-1-an" with an explicit deny in a resource-based policy
2026-12-12 17:13:51         39 README.txt
```

Trước khi có policy, request HTTP vẫn thành công. Sau khi đặt, S3 báo `IsPublic: false` (policy không làm bucket công khai), request HTTP bị từ chối với lý do `explicit deny in a resource-based policy`, còn request HTTPS bình thường vẫn chạy. Câu Deny chặn được cả role admin, đúng như quy tắc 2 ở mục 1.2.

Trên console, bucket policy hiện ở tab **Permissions**, ngay dưới Block Public Access. Console cũng nhắc rằng truy cập công khai đang bị BPA chặn:

![Bucket policy trên console: câu DenyInsecureTransport, kèm thông báo Public access is blocked because Block Public Access settings are turned on]({{ site.baseurl }}/assets/images/post_247/console-02-policy.jpg)

Cùng kiểu điều kiện này còn làm được nhiều luật khác: bắt buộc TLS 1.2 trở lên (`s3:TlsVersion`), chỉ cho truy cập từ một VPC endpoint (`aws:SourceVpce`, Bài 9), hay bắt buộc mọi object tải lên phải dùng SSE-KMS (`s3:x-amz-server-side-encryption`).

#### 4. Mã hoá

Mã hoá trong S3 có hai phần: **trên đường truyền** (in transit), tức dữ liệu đi giữa client và S3, được bảo vệ bằng HTTPS như mục 3 vừa bắt buộc; và **khi lưu** (at rest), tức dữ liệu nằm trên đĩa của AWS. Phần này nói về mã hoá khi lưu.

##### 4.1. Các kiểu mã hoá

Từ đầu năm 2023, mọi object mới đều được mã hoá khi lưu, không tắt được. Câu hỏi chỉ còn là **ai giữ khoá** và **ai kiểm soát việc dùng khoá**:

| Kiểu | Khoá nằm ở đâu | Bạn kiểm soát được gì | Chi phí | Khi nào dùng |
|---|---|---|---|---|
| **SSE-S3** (mặc định) | S3 tự quản lý hoàn toàn | Không có gì | Miễn phí | Hầu hết dữ liệu |
| **SSE-KMS** | KMS: khoá AWS quản lý (`aws/s3`) hoặc khoá bạn tạo (customer managed key) | Ai được dùng khoá (key policy), xoay khoá, xem log mỗi lần dùng trong CloudTrail, tắt khoá để "khoá" dữ liệu | Phí request KMS; khoá tự tạo thêm 1 USD/tháng | Dữ liệu cần kiểm toán, cần tách quyền đọc dữ liệu khỏi quyền quản trị S3 |
| **DSSE-KMS** | KMS, mã hoá hai lớp | Như SSE-KMS | Đắt hơn SSE-KMS | Khi quy định bắt buộc mã hoá hai lớp |
| **SSE-C** | Bạn gửi khoá kèm mỗi request, S3 không lưu khoá | Toàn bộ khoá | Miễn phí phía S3 | Khi khoá bắt buộc phải nằm ngoài AWS; mất khoá là mất dữ liệu |
| **Client-side** | Bạn mã hoá trước khi tải lên | Toàn bộ | Tuỳ | S3 không bao giờ thấy dữ liệu gốc |

Điểm khác biệt quan trọng nhất giữa SSE-S3 và SSE-KMS là **quyền**. Với SSE-S3, ai có `s3:GetObject` là đọc được. Với SSE-KMS, người đọc còn cần quyền `kms:Decrypt` trên khoá. Nhờ đó, bạn có thể cho một đội vận hành quản lý bucket mà vẫn không đọc được dữ liệu.

##### 4.2. Thử SSE-KMS

Tải một file với `--sse aws:kms` để dùng SSE-KMS thay cho mặc định SSE-S3 của bucket. Không chỉ định khoá thì S3 dùng khoá AWS quản lý `aws/s3`:

```bash
echo "Hop dong thue nha" > secret.txt
aws s3 cp secret.txt s3://$T/private/secret.txt --sse aws:kms
aws s3api head-object --bucket $T --key private/secret.txt \
  --query "{SSE:ServerSideEncryption,Key:SSEKMSKeyId,BucketKey:BucketKeyEnabled}"
aws kms describe-key --key-id alias/aws/s3 --query "KeyMetadata.{Manager:KeyManager,State:KeyState,Arn:Arn}"
aws s3 cp s3://$T/private/secret.txt -
```

```
upload: ./secret.txt to s3://todo-tf-files-111122223333-ap-southeast-1-an/private/secret.txt
{
    "SSE": "aws:kms",
    "Key": "arn:aws:kms:ap-southeast-1:111122223333:key/10c12137-f88f-4200-9c69-f18690d73088",
    "BucketKey": null
}
{
    "Manager": "AWS",
    "State": "Enabled",
    "Arn": "arn:aws:kms:ap-southeast-1:111122223333:key/10c12137-f88f-4200-9c69-f18690d73088"
}
Hop dong thue nha
```

`ServerSideEncryption` giờ là `aws:kms` thay vì `AES256`, và `SSEKMSKeyId` trỏ tới đúng khoá `aws/s3` (`KeyManager: AWS`). Việc đọc vẫn trong suốt: role admin có quyền dùng khoá, nên `cp` trả về nội dung như bình thường.

Có hai điều cần biết khi dùng SSE-KMS ở quy mô lớn. Mỗi lần ghi và đọc object, S3 gọi KMS một lần, và KMS có **giới hạn số request mỗi giây** cũng như tính phí theo request. **Bucket Key** (bật sẵn trong form tạo bucket ở Bài 23) giải quyết việc này bằng cách tạo một khoá trung gian ở mức bucket, giảm số lần gọi KMS tới khoảng 99%. Bucket Key được bật theo cấu hình mã hoá mặc định của bucket, hoặc theo từng request bằng tham số `--bucket-key-enabled`. Ở đây mã hoá mặc định của bucket là SSE-S3 và lệnh `cp` không bật Bucket Key, nên `BucketKey` là `null`.

#### 5. Presigned URL: cho người dùng tải file mà không cần quyền AWS

Giờ tới phần chính của bài: thêm tính năng đính kèm file vào todo app. Mục tiêu là bucket vẫn đóng kín như hiện tại, nhưng người dùng tải được file lên và xem lại được file của họ.

##### 5.1. Presigned URL hoạt động thế nào

Mỗi request gửi tới AWS đều phải được **ký** bằng credentials (Signature Version 4). Thường thì chữ ký nằm trong header `Authorization`. Presigned URL đưa toàn bộ chữ ký vào **query string** của URL. Nhờ vậy, ai cầm URL cũng gửi được request đó, mà không cần có credentials.

Luồng tải file lên của todo app đi như sau:

1. Trình duyệt gọi todo API: "tôi muốn đính kèm file `hoa-don.jpg` kiểu `image/jpeg` vào todo số 1".
2. API kiểm tra (todo có tồn tại không, kiểu file có được phép không), tự chọn key, rồi dùng credentials **của chính nó** (IAM role của máy) để ký một URL cho thao tác `PutObject` trên đúng key đó, hết hạn sau 5 phút. Việc ký diễn ra ngay trong app, không gọi tới AWS.
3. Trình duyệt `PUT` file thẳng lên S3 bằng URL đó. Dữ liệu không đi qua API.
4. S3 kiểm tra chữ ký, hạn dùng, và quyền của người đã ký. Hợp lệ thì lưu file.

Từ luồng này có vài tính chất quan trọng:

- URL chỉ làm được **đúng thao tác** đã ký (PUT hay GET), trên **đúng key** đã ký, với **đúng các header** đã ký (như `Content-Type`). Đổi bất kỳ thứ gì thì chữ ký không còn khớp.
- URL mang **quyền của người ký**. Nếu role của API không có `s3:PutObject` trên key đó, URL cũng không dùng được.
- URL hết hạn theo `ExpiresIn`, nhưng **không thể sống lâu hơn credentials đã ký nó**. Credentials tạm thời của IAM role thường hết hạn sau vài giờ, nên URL ký bằng role cũng chết theo, dù `ExpiresIn` dài hơn. Tối đa của `ExpiresIn` là 7 ngày.
- Presigned URL không thu hồi được từng cái một. Vì vậy, nên đặt thời hạn ngắn (vài phút) và cấp URL mới mỗi lần cần.

##### 5.2. Thêm API đính kèm vào todo app

Todo API tới giờ chỉ dùng thư viện chuẩn của Python. Ký presigned URL bằng tay theo Signature V4 làm được nhưng dài và dễ sai, nên phần đính kèm dùng **boto3**, SDK chính thức của AWS cho Python. Để phần todo cũ vẫn chạy khi chưa cài boto3, app chỉ import boto3 khi có biến môi trường `S3_BUCKET`.

App có thêm hai route:

| Route | Làm gì | Trả về |
|---|---|---|
| `POST /api/todos/<id>/attachments` | Nhận `filename` và `content_type`, kiểm tra, sinh key, ký URL PUT | `key`, `upload_url`, header bắt buộc, thời hạn |
| `GET /api/todos/<id>/attachments` | Liệt kê object dưới prefix `attachments/todo-<id>/`, ký URL GET cho từng file | Danh sách file kèm `download_url` |

Phần đầu file thêm cấu hình và tạo S3 client:

```python
# Bài 24: file đính kèm nằm trong S3, app chỉ cấp presigned URL.
S3_BUCKET = os.environ.get("S3_BUCKET")
URL_TTL = int(os.environ.get("URL_TTL", "300"))  # presigned URL hết hạn sau 5 phút
ALLOWED_TYPES = {"image/jpeg", "image/png", "application/pdf", "text/plain"}

s3 = None
if S3_BUCKET:
    import boto3  # chỉ cần cài boto3 khi bật file đính kèm
    from botocore.config import Config

    # Credentials lấy theo thứ tự mặc định của SDK: biến môi trường, profile,
    # rồi IAM role của máy EC2 / container. Code không chứa access key nào.
    # addressing_style="virtual" để URL dùng endpoint theo region
    # (https://<bucket>.s3.<region>.amazonaws.com). Nếu không, presigned URL có thể
    # trỏ tới endpoint chung s3.amazonaws.com và S3 trả 307 TemporaryRedirect.
    s3 = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "ap-southeast-1"),
                      config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}))

ATTACH_PATH = re.compile(r"^/api/todos/(\d+)/attachments$")
```

Hai hàm xử lý route mới:

```python
    def create_attachment(self, todo_id):
        """Cấp một presigned URL để client tự PUT file thẳng lên S3."""
        # Đọc body trước mọi kiểm tra, để body không bị bỏ lại trên kết nối keep-alive.
        try:
            body = self.read_json()
            filename, content_type = body["filename"], body["content_type"]
        except (ValueError, KeyError, TypeError):
            return self.send_json(400, {"error": 'body phải là {"filename": "...", "content_type": "..."}'})
        if not s3:
            return self.send_json(501, {"error": "chưa cấu hình S3_BUCKET"})
        if not todo_exists(todo_id):
            return self.send_json(404, {"error": "không có todo này"})
        if content_type not in ALLOWED_TYPES:
            return self.send_json(400, {"error": f"chỉ nhận {sorted(ALLOWED_TYPES)}"})

        key = f"attachments/todo-{todo_id}/{uuid.uuid4().hex[:8]}-{safe_name(filename)}"
        url = s3.generate_presigned_url(
            "put_object",
            Params={"Bucket": S3_BUCKET, "Key": key, "ContentType": content_type},
            ExpiresIn=URL_TTL,
        )
        # Client phải gửi đúng Content-Type này, vì nó nằm trong chữ ký.
        self.send_json(201, {"key": key, "upload_url": url, "method": "PUT",
                             "headers": {"Content-Type": content_type}, "expires_in": URL_TTL})

    def list_attachments(self, todo_id):
        """Liệt kê file của một todo, mỗi file kèm presigned URL để tải về."""
        if not s3:
            return self.send_json(501, {"error": "chưa cấu hình S3_BUCKET"})
        resp = s3.list_objects_v2(Bucket=S3_BUCKET, Prefix=f"attachments/todo-{todo_id}/")
        files = []
        for obj in resp.get("Contents", []):
            url = s3.generate_presigned_url(
                "get_object", Params={"Bucket": S3_BUCKET, "Key": obj["Key"]}, ExpiresIn=URL_TTL)
            files.append({"key": obj["Key"], "size": obj["Size"], "download_url": url})
        self.send_json(200, files)
```

Vài quyết định trong code đáng giải thích, vì chúng là những lỗi bảo mật hay gặp khi làm tính năng tải file:

| Chỗ trong code | Vì sao |
|---|---|
| **App** chọn key, không dùng tên file người dùng gửi làm key | Nếu để client chọn key, họ có thể ghi đè file của todo khác (`attachments/todo-2/...`) hay ghi ra ngoài prefix |
| Thêm 8 ký tự ngẫu nhiên vào đầu tên file | Hai lần tải file cùng tên không ghi đè nhau |
| `safe_name` bỏ mọi ký tự lạ và đường dẫn | Tên như `../../etc/passwd` hay có dấu cách không lọt vào key |
| Chỉ nhận vài `content_type` | Không cho tải file thực thi; `Content-Type` được ký vào URL nên client không đổi được |
| `URL_TTL` 5 phút | URL bị lộ (ví dụ qua log) cũng nhanh chóng vô dụng |
| Không có access key trong code | boto3 tự lấy credentials từ IAM role của máy khi chạy trên EC2 hay container (Bài 6) |

File `app.py` đầy đủ dài khoảng 170 dòng. Phần còn lại (đọc ghi todo, CORS cho API) giữ nguyên như Bài 4, chỉ thêm hàm `read_json`, `todo_exists`, `safe_name` và hai nhánh route.

##### 5.3. Chạy thử bằng curl

Chạy app trên máy với biến `S3_BUCKET` trỏ tới bucket Terraform. App dùng credentials của profile `admin` trên máy; trên EC2, nó sẽ dùng role của máy:

```bash
python3 -m venv .venv && .venv/bin/pip install boto3
S3_BUCKET=$T PORT=8024 .venv/bin/python api/app.py
```

Ở một terminal khác, tạo một todo rồi xin URL tải file lên cho todo đó:

```bash
A=http://localhost:8024
curl -s -X POST $A/api/todos -H 'Content-Type: application/json' -d '{"title":"Dong tien dien"}'
curl -s -X POST $A/api/todos/1/attachments -H 'Content-Type: application/json' \
  -d '{"filename":"anh chup hoa don.jpg","content_type":"image/jpeg"}' | tee resp.json | python3 -m json.tool
URL=$(python3 -c 'import json;print(json.load(open("resp.json"))["upload_url"])')
```

```
{"id": 1, "title": "Dong tien dien", "created_at": 1797070860}
{
    "key": "attachments/todo-1/3582c3dc-anh_chup_hoa_don.jpg",
    "upload_url": "https://todo-tf-files-111122223333-ap-southeast-1-an.s3.ap-southeast-1.amazonaws.com/attachments/todo-1/3582c3dc-anh_chup_hoa_don.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=ASIA...EXAMPLE%2F20261212%2Fap-southeast-1%2Fs3%2Faws4_request&X-Amz-Date=20261212T102100Z&X-Amz-Expires=300&X-Amz-SignedHeaders=content-type%3Bhost&X-Amz-Security-Token=...&X-Amz-Signature=...",
    "method": "PUT",
    "headers": {
        "Content-Type": "image/jpeg"
    },
    "expires_in": 300
}
```

(Tôi đã rút gọn access key, security token và chữ ký trong URL.) Key do app tự đặt: tên file có dấu cách đã thành dấu gạch dưới, và có thêm tiền tố ngẫu nhiên. Đọc query string của URL sẽ thấy đủ các thành phần của một chữ ký SigV4:

| Tham số | Ý nghĩa |
|---|---|
| `X-Amz-Credential` | Access key của người ký, kèm ngày, region, dịch vụ. Bắt đầu bằng `ASIA` nghĩa là credentials tạm thời |
| `X-Amz-Date`, `X-Amz-Expires` | Thời điểm ký và số giây URL còn hiệu lực (300) |
| `X-Amz-SignedHeaders` | Các header được ký: `content-type` và `host`. Client phải gửi đúng giá trị |
| `X-Amz-Security-Token` | Session token của credentials tạm thời |
| `X-Amz-Signature` | Chữ ký |

Giờ gửi file lên S3 bằng URL đó, hai lần. Lần đầu cố ý gửi sai `Content-Type` (`image/png` thay vì `image/jpeg`), lần sau gửi đúng:

```bash
curl -s -X PUT -H 'Content-Type: image/png' --data-binary @anh-chup.jpg "$URL" | grep -oE "<(Code|Message)>[^<]*</(Code|Message)>"
curl -s -o /dev/null -w "%{http_code}\n" -X PUT -H 'Content-Type: image/jpeg' --data-binary @anh-chup.jpg "$URL"
```

```
<Code>SignatureDoesNotMatch</Code>
<Message>The request signature we calculated does not match the signature you provided. Check your key and signing method.</Message>
200
```

Lần đầu bị từ chối với `SignatureDoesNotMatch`: `Content-Type` nằm trong chữ ký, nên đổi nó là làm hỏng chữ ký. Đây chính là cách app khoá kiểu file mà client được tải lên. Lần hai trả 200, file đã nằm trong S3.

Tiếp theo, xem danh sách file đính kèm của todo 1, tải file về bằng `download_url`, và so với file gốc. Hai lệnh cuối thử các trường hợp API phải từ chối:

```bash
curl -s $A/api/todos/1/attachments | tee list.json | python3 -m json.tool
DL=$(python3 -c 'import json;print(json.load(open("list.json"))[0]["download_url"])')
curl -s -o downloaded.jpg -w "%{http_code} %{content_type} %{size_download}\n" "$DL"
cmp anh-chup.jpg downloaded.jpg && echo "giong het file goc"
curl -s -X POST $A/api/todos/1/attachments -H 'Content-Type: application/json' -d '{"filename":"virus.exe","content_type":"application/x-msdownload"}'
curl -s -X POST $A/api/todos/9/attachments -H 'Content-Type: application/json' -d '{"filename":"a.txt","content_type":"text/plain"}'
```

```
[
    {
        "key": "attachments/todo-1/3582c3dc-anh_chup_hoa_don.jpg",
        "size": 27795,
        "download_url": "https://todo-tf-files-111122223333-ap-southeast-1-an.s3.ap-southeast-1.amazonaws.com/attachments/todo-1/3582c3dc-anh_chup_hoa_don.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=ASIA...EXAMPLE%2F20261212%2Fap-southeast-1%2Fs3%2Faws4_request&X-Amz-Date=20261212T102101Z&X-Amz-Expires=300&X-Amz-SignedHeaders=host&X-Amz-Security-Token=...&X-Amz-Signature=..."
    }
]
200 image/jpeg 27795
giong het file goc
{"error": "chỉ nhận ['application/pdf', 'image/jpeg', 'image/png', 'text/plain']"}
{"error": "không có todo này"}
```

File tải về có đúng `Content-Type` `image/jpeg` (lưu từ lúc PUT), đúng 27795 byte, và giống hệt file gốc. URL tải về chỉ ký header `host`, nên ai cầm URL trong 5 phút đều tải được, không cần gửi thêm gì. Hai trường hợp sai đều bị API từ chối trước khi có URL nào được ký.

##### 5.4. URL hết hạn

Để thấy URL hết hạn mà không phải chờ 5 phút, dùng `aws s3 presign` ký một URL GET chỉ sống 2 giây, gọi ngay, rồi gọi lại sau 4 giây:

```bash
URL=$(aws s3 presign s3://$T/docs/README.txt --expires-in 2)
curl -s -o /dev/null -w "%{http_code}\n" "$URL"
sleep 4
curl -s "$URL" | grep -oE "<(Code|Message)>[^<]*</(Code|Message)>"
```

```
200
<Code>AccessDenied</Code>
<Message>Request has expired</Message>
```

`aws s3 presign` là cách nhanh để tạo URL tải về khi cần chia sẻ một file trong thời gian ngắn, ví dụ gửi bản backup cho đồng nghiệp. Lệnh này chỉ ký được URL GET; muốn URL PUT thì dùng SDK như app.

##### 5.5. Lỗi 307 TemporaryRedirect

Lần đầu viết app, tôi tạo client bằng `boto3.client("s3")` mà không đặt `region_name` và `addressing_style`. URL sinh ra trỏ tới endpoint chung `https://<bucket>.s3.amazonaws.com/...` thay vì endpoint của region, và mọi lần PUT đều nhận:

```
307
<Code>TemporaryRedirect</Code>
```

Endpoint chung `s3.amazonaws.com` thuộc về `us-east-1`. Khi bucket nằm ở region khác và vừa mới tạo, S3 trả mã 307 để bảo client đi tới endpoint đúng region. curl mặc định không đi theo redirect, còn trình duyệt sẽ báo lỗi CORS khó hiểu (mục 6.2). Đặt rõ region và `addressing_style="virtual"` như code ở mục 5.2 thì URL dùng endpoint `<bucket>.s3.ap-southeast-1.amazonaws.com` và hết lỗi.

#### 6. CORS: khi trình duyệt gọi thẳng tới S3

curl không quan tâm tới CORS, nên mục 5 chạy được. Nhưng người dùng thật tải file từ **trang web** của todo app, chạy ở một domain khác với S3. Trình duyệt chỉ cho trang web gọi sang domain khác khi domain đó trả về header cho phép, và bucket S3 mặc định không trả header nào.

##### 6.1. Thử preflight bằng curl

Trước khi gửi `PUT` kèm header `Content-Type` tới domain khác, trình duyệt tự gửi một request `OPTIONS` (preflight) hỏi: "trang ở origin này có được PUT với header này không?". Ta giả lập request đó bằng curl, trước và sau khi thêm cấu hình CORS cho bucket. File `cors.json` cho phép hai origin của frontend được GET và PUT:

```bash
cat > cors.json <<EOF
{
  "CORSRules": [{
    "AllowedOrigins": ["http://localhost:8080", "https://app.example.com"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }]
}
EOF
preflight() {
  curl -s -i -X OPTIONS "https://$T.s3.ap-southeast-1.amazonaws.com/attachments/todo-1/test.jpg" \
    -H "Origin: $1" -H "Access-Control-Request-Method: PUT" -H "Access-Control-Request-Headers: content-type" \
    | grep -iE "^HTTP|^access-control|<Code>|<Message>"
}
preflight http://localhost:8080
aws s3api put-bucket-cors --bucket $T --cors-configuration file://cors.json
preflight http://localhost:8080
preflight https://evil.example.net
```

```
HTTP/1.1 403 Forbidden
<Error><Code>AccessForbidden</Code><Message>CORSResponse: CORS is not enabled for this bucket.</Message>...</Error>

HTTP/1.1 200 OK
Access-Control-Allow-Origin: http://localhost:8080
Access-Control-Allow-Methods: GET, PUT
Access-Control-Allow-Headers: content-type
Access-Control-Expose-Headers: ETag
Access-Control-Max-Age: 3000
Access-Control-Allow-Credentials: true

HTTP/1.1 403 Forbidden
<Error><Code>AccessForbidden</Code><Message>CORSResponse: This CORS request is not allowed. This is usually because the evalution of Origin, request method / Access-Control-Request-Method or Access-Control-Request-Headers are not whitelisted by the resource's CORS spec.</Message>...</Error>
```

Ba kết quả tương ứng ba tình huống. Khi bucket chưa có CORS, S3 nói thẳng `CORS is not enabled for this bucket`. Sau khi thêm, preflight từ `http://localhost:8080` được trả về đủ các header `Access-Control-Allow-*`, trình duyệt sẽ cho đi tiếp. Còn origin lạ `evil.example.net` vẫn bị từ chối vì không nằm trong `AllowedOrigins`.

Các trường của một CORS rule:

| Trường | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `AllowedOrigins` | Các trang web (scheme + domain + port) được gọi | `http://localhost:8080` để thử, `https://app.example.com` cho production | Thêm domain thật của frontend; tránh `*` cho thao tác PUT |
| `AllowedMethods` | Các method được phép | `GET`, `PUT` | Thêm `POST` nếu dùng presigned POST (form upload), `HEAD` nếu cần |
| `AllowedHeaders` | Header mà trang web được gửi kèm | `Content-Type` | Thêm các header `x-amz-meta-*` nếu client gửi metadata tự đặt |
| `ExposeHeaders` | Header của response mà JavaScript được đọc | `ETag` | Thêm `x-amz-version-id` nếu frontend cần biết version |
| `MaxAgeSeconds` | Trình duyệt được nhớ kết quả preflight bao lâu | 3000 giây | Tăng để giảm số request preflight |

Lưu ý rằng CORS **không phải** là cơ chế bảo mật của S3. Nó chỉ quyết định trình duyệt có cho JavaScript gọi hay không; curl hay một server bất kỳ vẫn gọi được, miễn có quyền. Quyền thật vẫn nằm ở presigned URL và các policy.

##### 6.2. Thử bằng trình duyệt

Để thấy CORS trong một trình duyệt thật, tôi viết một trang HTML nhỏ, `web/upload.html`, chạy ở `http://localhost:8080` (bằng `python3 -m http.server 8080`). Trang có một ô nội dung và hai nút. Nút **Tải lên** gọi todo API để xin presigned URL, rồi dùng `fetch` để PUT nội dung đó thẳng lên S3. Nút **Xem file đính kèm** gọi API lấy danh sách, rồi tải từng file `.txt` về bằng `download_url`:

```javascript
// 1. Xin presigned URL từ todo API
const r = await fetch(`${API}/api/todos/1/attachments`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ filename: "ghi-chu.txt", content_type: "text/plain" }),
});
const info = await r.json();
// 2. PUT file thẳng lên S3, không đi qua API
const put = await fetch(info.upload_url, {
  method: "PUT",
  headers: info.headers,
  body: new Blob([content], { type: "text/plain" }),
});
```

Lần thử đầu, tôi tạm xoá cấu hình CORS của bucket (`aws s3api delete-bucket-cors`). Bước 1 thành công vì todo API có trả header CORS, nhưng bước 2 thất bại:

![Trang upload: bước 1 API trả về key; bước 2 PUT lên S3 thất bại, TypeError: Failed to fetch]({{ site.baseurl }}/assets/images/post_247/web-01-cors-blocked.jpg)

JavaScript chỉ nhận được một lỗi chung chung `TypeError: Failed to fetch`, không có mã HTTP nào. Lý do thật nằm trong Console của DevTools:

```
Access to fetch at 'https://todo-tf-files-111122223333-ap-southeast-1-an.s3.ap-southeast-1.amazonaws.com/attachments/todo-1/fa3a29d0-ghi-chu.txt?X-Amz-Algorithm=...' from origin 'http://localhost:8080' has been blocked by CORS policy: Response to preflight request doesn't pass access control check: No 'Access-Control-Allow-Origin' header is present on the requested resource.
```

Đây là thông báo bạn sẽ gặp mỗi khi quên cấu hình CORS cho bucket, và cũng là thông báo hiện ra khi gặp lỗi 307 ở mục 5.5. Đặt lại `cors.json`, tải lại trang rồi bấm hai nút:

![Trang upload: PUT lên S3 HTTP 200 kèm ETag; danh sách file của todo 1 gồm ảnh và ghi-chu.txt với nội dung đọc lại được]({{ site.baseurl }}/assets/images/post_247/web-02-upload-ok.jpg)

Lần này PUT trả HTTP 200, và JavaScript đọc được header `ETag` nhờ `ExposeHeaders`. Danh sách đính kèm của todo 1 có cả ảnh tải lên bằng curl lẫn file ghi chú vừa tải từ trình duyệt, và nội dung file được đọc lại qua `download_url`.

Trên console, cấu hình CORS nằm ở cuối tab **Permissions**:

![Cross-origin resource sharing (CORS) trên console: AllowedHeaders Content-Type, AllowedMethods GET PUT, AllowedOrigins localhost:8080 và app.example.com, ExposeHeaders ETag, MaxAgeSeconds 3000]({{ site.baseurl }}/assets/images/post_247/console-03-cors.jpg)

#### 7. Làm bằng Terraform

Các mục trên đặt bucket policy và CORS bằng CLI. Phần này đưa chúng vào stack `infra/s3` của Bài 23, và thêm một thứ quan trọng mà CLI chưa làm: **IAM policy cho todo API**, chỉ cho đúng những quyền app cần.

##### 7.1. Code

Thêm file `security.tf` vào `infra/s3`:

```hcl
# ---------- Bài 24: bảo mật bucket ----------

# Bucket policy: từ chối mọi request không đi qua HTTPS.
data "aws_iam_policy_document" "bucket" {
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      aws_s3_bucket.files.arn,
      "${aws_s3_bucket.files.arn}/*",
    ]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "files" {
  bucket = aws_s3_bucket.files.id
  policy = data.aws_iam_policy_document.bucket.json

  # Policy chỉ được đặt sau khi Block Public Access đã bật,
  # để không bao giờ có lúc bucket có policy mà chưa được bảo vệ.
  depends_on = [aws_s3_bucket_public_access_block.files]
}

# CORS: cho phép trang web của todo app PUT/GET thẳng lên S3 bằng presigned URL.
variable "web_origins" {
  description = "Các origin của frontend được gọi thẳng tới bucket"
  type        = list(string)
  default     = ["http://localhost:8080", "https://app.example.com"]
}

resource "aws_s3_bucket_cors_configuration" "files" {
  bucket = aws_s3_bucket.files.id

  cors_rule {
    allowed_origins = var.web_origins
    allowed_methods = ["GET", "PUT"]
    allowed_headers = ["Content-Type"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

# Quyền tối thiểu cho todo API: chỉ đọc, ghi và liệt kê dưới prefix attachments/.
# Gắn policy này vào role của máy chạy API (ví dụ todo-api-ec2 ở Bài 13).
data "aws_iam_policy_document" "app" {
  statement {
    sid       = "ReadWriteAttachments"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${aws_s3_bucket.files.arn}/attachments/*"]
  }

  statement {
    sid       = "ListAttachments"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.files.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["attachments/*"]
    }
  }
}

resource "aws_iam_policy" "app" {
  name        = "todo-attachments-s3"
  description = "todo API: doc ghi file dinh kem trong S3"
  policy      = data.aws_iam_policy_document.app.json
}

output "app_policy_arn" { value = aws_iam_policy.app.arn }
```

Các khối đáng chú ý:

| Khối | Vai trò | Ghi chú |
|---|---|---|
| `aws_iam_policy_document` | Viết policy bằng HCL thay vì chuỗi JSON | Terraform kiểm tra cú pháp, và tham chiếu ARN của bucket thay vì gõ tay |
| `aws_s3_bucket_policy` + `depends_on` | Gắn bucket policy | Đợi BPA được đặt xong rồi mới đặt policy |
| `aws_s3_bucket_cors_configuration` | Cấu hình CORS | Danh sách origin đưa ra biến, để mỗi môi trường đặt domain riêng |
| `aws_iam_policy.app`, câu `ReadWriteAttachments` | App chỉ được PUT và GET object dưới `attachments/` | Không có `DeleteObject`, không đọc được `private/` hay `docs/` |
| Câu `ListAttachments` với `s3:prefix` | App chỉ được liệt kê dưới `attachments/` | `ListBucket` là quyền trên **bucket** (ARN không có `/*`), nên giới hạn prefix phải làm bằng điều kiện |

Nhớ lại mục 5.1: presigned URL mang quyền của người ký. Vì role của app chỉ có quyền trên `attachments/*`, mọi URL mà app ký cũng chỉ dùng được trong phạm vi đó, kể cả khi code có lỗi.

##### 7.2. Plan và apply

```bash
cd infra/s3
terraform plan -out tfplan
terraform apply tfplan
```

```
  # aws_iam_policy.app will be created
  # aws_s3_bucket_cors_configuration.files will be created
  # aws_s3_bucket_policy.files will be created
Plan: 3 to add, 0 to change, 0 to destroy.

aws_s3_bucket_policy.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_bucket_cors_configuration.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_iam_policy.app: Creation complete after 2s [id=arn:aws:iam::111122223333:policy/todo-attachments-s3]
Apply complete! Resources: 3 added, 0 changed, 0 destroyed.
app_policy_arn = "arn:aws:iam::111122223333:policy/todo-attachments-s3"
```

Bucket policy và CORS đã được đặt bằng CLI trước đó, nhưng Terraform không biết điều này nên coi là "tạo mới". Với S3, "tạo" bucket policy hay CORS thực chất là ghi đè cấu hình hiện có, nên apply thành công và nội dung giống hệt. Từ giờ, hai cấu hình này do Terraform quản lý.

Khi đưa app lên EC2, gắn policy này vào role của máy (`aws iam attach-role-policy --role-name todo-api-ec2 --policy-arn <app_policy_arn>`), đặt biến môi trường `S3_BUCKET`, và cài boto3 (thêm `RUN pip install boto3` vào Dockerfile nếu chạy bằng container).

#### 8. Kiểm tra: bucket có đủ an toàn không

Ba mức kiểm tra như thường lệ: đọc lại cấu hình, hỏi AWS xem policy cho phép những gì, và thử thật từ bên ngoài.

##### 8.1. Đọc lại cấu hình

```bash
aws s3api get-bucket-policy-status --bucket $T
aws s3api get-bucket-cors --bucket $T --query "CORSRules[0].AllowedOrigins"
terraform -chdir=infra/s3 plan -detailed-exitcode >/dev/null; echo "plan exit=$?"
```

```
{
    "PolicyStatus": {
        "IsPublic": false
    }
}
[
    "https://app.example.com",
    "http://localhost:8080"
]
plan exit=0
```

Bucket có policy nhưng không công khai, CORS chỉ có hai origin đã chọn, và Terraform không thấy lệch so với code.

##### 8.2. Hỏi AWS: policy của app cho phép gì

Thay vì gắn policy vào một role thật rồi thử từng lệnh, IAM có **policy simulator** để hỏi "với policy này, thao tác X trên tài nguyên Y có được phép không". Lấy nội dung policy `todo-attachments-s3` rồi mô phỏng ba thao tác trên hai object, một trong `attachments/` và một trong `private/`:

```bash
aws iam get-policy-version --policy-arn arn:aws:iam::$ACC:policy/todo-attachments-s3 --version-id v1 \
  --query PolicyVersion.Document --output json > app-policy.json
sim() {
  aws iam simulate-custom-policy --policy-input-list "$(cat app-policy.json)" \
    --action-names s3:PutObject s3:GetObject s3:DeleteObject --resource-arns "arn:aws:s3:::$T/$1" \
    --query "EvaluationResults[].[EvalActionName,EvalDecision]" --output text | sed "s|^|$1\t|"
}
sim attachments/todo-1/a.jpg
sim private/secret.txt
```

```
attachments/todo-1/a.jpg	s3:PutObject	allowed
attachments/todo-1/a.jpg	s3:GetObject	allowed
attachments/todo-1/a.jpg	s3:DeleteObject	implicitDeny
private/secret.txt	s3:PutObject	implicitDeny
private/secret.txt	s3:GetObject	implicitDeny
private/secret.txt	s3:DeleteObject	implicitDeny
```

Kết quả đúng như thiết kế: app đọc và ghi được file đính kèm nhưng không xoá được, và không đụng tới gì ngoài `attachments/`. `implicitDeny` nghĩa là không có câu nào cho phép (quy tắc 1 ở mục 1.2). Mô phỏng thêm `s3:ListBucket` với điều kiện `s3:prefix` (tham số `--context-entries ContextKeyName=s3:prefix,ContextKeyValues=attachments/todo-1/,ContextKeyType=string`) cho kết quả `allowed`, còn với prefix `private/` là `implicitDeny`.

##### 8.3. Thử thật

Hai lần thử cuối từ góc nhìn người ngoài: gọi một object qua HTTP thường, và (đã làm ở mục 5.4) dùng một presigned URL đã hết hạn:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://$T.s3.ap-southeast-1.amazonaws.com/docs/README.txt
```

```
403
```

Request không có chữ ký bị từ chối như ở Bài 23, và giờ có thêm lớp thứ hai: kể cả request có chữ ký mà đi qua HTTP cũng bị câu Deny chặn. Cùng với kết quả ở mục 5.3 và 5.4 (sai `Content-Type` thì `SignatureDoesNotMatch`, quá hạn thì `Request has expired`), ta đã thử đủ các đường vào bucket.

#### Dọn tài nguyên

Bài 25 tiếp tục dùng bucket `todo-tf-files-...` (đã bật versioning) để làm lifecycle, replication và event notification, nên **giữ lại** stack `infra/s3`. Chỉ cần dừng app và trang thử đang chạy trên máy (Ctrl+C), và xoá file thử trong bucket:

```bash
aws s3 rm s3://$T/attachments/ --recursive
aws s3 rm s3://$T/private/ --recursive
```

Vì bucket có versioning, hai lệnh trên chỉ thêm delete marker; các phiên bản cũ sẽ được dọn khi `terraform destroy` ở cuối Bài 25 (nhờ `force_destroy = true`). Policy `todo-attachments-s3` cũng nằm trong stack, sẽ bị xoá cùng lúc. Nếu bạn dừng series ở đây, chạy `terraform -chdir=infra/s3 destroy` ngay.

#### Tóm tắt

- Một request tới S3 phải qua nhiều lớp: **Block Public Access**, **bucket policy**, **IAM policy**, và quyền **KMS** nếu object dùng SSE-KMS. Mặc định là từ chối; một câu **Deny rõ ràng** thắng mọi Allow; cùng tài khoản thì IAM **hoặc** bucket policy cho phép là đủ, khác tài khoản thì cần **cả hai**.
- **Block Public Access** chặn mọi đường công khai bất kể policy viết gì, đặt được ở mức bucket và mức tài khoản. Lab cho thấy nó từ chối ngay khi đặt một policy `"Principal": "*"`.
- **Bucket policy** hay dùng để đặt luật cho mọi người, như từ chối request không có HTTPS bằng điều kiện `aws:SecureTransport = false`.
- Mọi object đều được mã hoá khi lưu. **SSE-S3** miễn phí và đủ cho hầu hết trường hợp; **SSE-KMS** thêm kiểm soát quyền dùng khoá và log CloudTrail, kèm phí và giới hạn request (giảm bằng **Bucket Key**); **SSE-C** khi bạn tự giữ khoá.
- **Presigned URL** cho người không có quyền AWS thực hiện **một** thao tác trên **một** object trong thời gian ngắn, bằng quyền của người ký. Header được ký (như `Content-Type`) không đổi được. URL không sống lâu hơn credentials đã ký nó.
- Trình duyệt gọi thẳng S3 cần **CORS** trên bucket; thiếu CORS thì JavaScript chỉ thấy `Failed to fetch`. CORS không phải cơ chế phân quyền.
- Todo API giờ có `POST/GET /api/todos/<id>/attachments`, dùng boto3 ký URL. Terraform quản lý bucket policy, CORS và IAM policy quyền tối thiểu cho app.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Bảo đảm không bucket nào trong tài khoản bị công khai, kể cả khi có người sửa policy" | **Block Public Access ở mức tài khoản** (hoặc SCP ở mức Organizations) |
| "Bắt buộc mọi request tới bucket dùng HTTPS" | Bucket policy **Deny** khi `aws:SecureTransport = false` |
| "Bắt buộc mọi object tải lên phải mã hoá bằng KMS" | Mã hoá mặc định SSE-KMS, hoặc bucket policy Deny `PutObject` khi thiếu header `x-amz-server-side-encryption: aws:kms` |
| "Cần log mỗi lần dữ liệu được giải mã, tách quyền đọc dữ liệu khỏi quyền quản trị S3" | **SSE-KMS** với customer managed key |
| "Công ty phải tự quản lý khoá, AWS không được lưu khoá" | **SSE-C** hoặc mã hoá phía client |
| "SSE-KMS bị throttle hoặc chi phí KMS cao khi có nhiều object" | Bật **S3 Bucket Key** |
| "Người dùng không có tài khoản AWS cần tải file lên hay tải về trong thời gian ngắn" | **Presigned URL** |
| "Ứng dụng web gọi S3 bị lỗi `No 'Access-Control-Allow-Origin'`" | Thêm **CORS** cho bucket |
| "Tài khoản B cần đọc bucket của tài khoản A" | Bucket policy của A cho phép B, **và** IAM policy trong B cho phép danh tính đó |
| "Chỉ cho truy cập bucket từ trong VPC, không qua internet" | Gateway endpoint cho S3 + bucket policy với `aws:SourceVpce` |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng di động cho phép người dùng tải ảnh lên S3. Người dùng không có tài khoản AWS. Đội phát triển không muốn ảnh đi qua backend, và không muốn bucket công khai. Giải pháp nào phù hợp nhất?

- A. Tắt Block Public Access và cho phép `s3:PutObject` với `"Principal": "*"`.
- B. Backend tạo presigned URL cho `PutObject`, ứng dụng dùng URL đó để tải ảnh thẳng lên S3.
- C. Tạo một IAM user cho mỗi người dùng và gửi access key về ứng dụng.
- D. Ứng dụng gửi ảnh tới backend, backend ghi vào S3.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Presigned URL cho phép tải thẳng lên S3 trong thời gian ngắn, trên đúng một key, mà không cần bucket công khai hay quyền AWS phía client. A mở bucket cho cả thế giới ghi. C không mở rộng được và để lộ credentials lâu dài. D an toàn nhưng làm ảnh đi qua backend, trái với yêu cầu.
</details>

**Câu 2.** Đội bảo mật yêu cầu mọi request tới một bucket phải dùng HTTPS. Cách nào đáp ứng?

- A. Bật default encryption SSE-S3.
- B. Bật Block Public Access.
- C. Thêm bucket policy với câu Deny cho mọi principal khi `aws:SecureTransport` là `false`.
- D. Thêm CORS rule chỉ cho phép origin `https://`.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Điều kiện `aws:SecureTransport` cho biết request có đi qua TLS hay không, và câu Deny chặn mọi request HTTP (lab mục 3.2). A là mã hoá khi lưu, không liên quan tới đường truyền. B chặn công khai, không chặn HTTP. D chỉ ảnh hưởng tới trình duyệt và nói về origin của trang web, không phải giao thức tới S3.
</details>

**Câu 3.** Một công ty cần mã hoá dữ liệu trong S3, đồng thời phải ghi lại mỗi lần dữ liệu được giải mã và có khả năng thu hồi quyền giải mã mà không đổi quyền S3. Chọn kiểu mã hoá nào?

- A. SSE-S3.
- B. SSE-KMS với customer managed key.
- C. SSE-C.
- D. Không cần, vì S3 đã mã hoá mặc định.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Với SSE-KMS, mỗi lần dùng khoá được ghi vào CloudTrail, và key policy của customer managed key quyết định ai được giải mã, độc lập với quyền S3. A không cho kiểm soát hay log riêng việc dùng khoá. C buộc công ty tự quản lý và gửi khoá kèm mỗi request. D chỉ đúng một nửa: dữ liệu có được mã hoá, nhưng bằng SSE-S3, không đáp ứng yêu cầu log và thu hồi.
</details>

**Câu 4.** Một trang web ở `https://app.example.com` dùng JavaScript để tải file lên S3 bằng presigned URL hợp lệ. Gọi bằng curl thì thành công, nhưng trong trình duyệt thì báo lỗi "blocked by CORS policy". Nguyên nhân là gì?

- A. Presigned URL đã hết hạn.
- B. Bucket chưa có CORS rule cho phép origin `https://app.example.com` với method PUT.
- C. Block Public Access đang bật.
- D. Bucket chưa bật versioning.

<details markdown="1">
<summary>Đáp án</summary>

**B.** curl không kiểm tra CORS, còn trình duyệt thì có. Lỗi CORS nghĩa là preflight không nhận được header `Access-Control-Allow-Origin` phù hợp (lab mục 6.2). A sẽ làm cả curl thất bại. C không ảnh hưởng tới presigned URL, vì request được ký bằng quyền của người ký. D không liên quan.
</details>

**Câu 5.** Một ứng dụng ở tài khoản B cần đọc object trong bucket của tài khoản A. Bucket policy của A đã cho phép role của ứng dụng (ARN của role trong B) được `s3:GetObject`. Ứng dụng vẫn nhận Access Denied. Thiếu gì?

- A. Tắt Block Public Access trên bucket của A.
- B. IAM policy của role trong tài khoản B chưa cho phép `s3:GetObject` trên bucket của A.
- C. Phải bật ACL trên bucket.
- D. Phải dùng presigned URL.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Truy cập khác tài khoản cần cả hai phía cùng cho phép: bucket policy bên A **và** IAM policy bên B (mục 1.2). A sai vì cho một tài khoản cụ thể truy cập không phải là "công khai", nên BPA không chặn. C không cần với Bucket owner enforced. D là một cách khác, nhưng không phải thứ còn thiếu.
</details>

Bucket giờ đã an toàn, và todo app đã có tính năng đính kèm file. Nhưng dữ liệu cứ thế lớn dần: các phiên bản cũ không bao giờ bị xoá, file cũ vẫn nằm ở Standard, và nếu cả region Singapore gặp sự cố thì không còn bản sao nào. Bài sau, S3 phần 3, giải quyết những việc này bằng **lifecycle rule**, **replication** sang region khác, **Object Lock**, **event notification** khi có file mới, và cách tải file lớn bằng **multipart upload**.
