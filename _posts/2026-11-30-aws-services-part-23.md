---
layout: post
title:  "246. AWS cho backend developer (Bài 23: S3 phần 1: bucket, object, key, storage class, versioning)."
date:   2026-11-30 11:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, S3, Storage Class, Versioning, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 23
---
Tới đây, todo API đã chạy trên nhiều máy sau một ALB, có tên miền và HTTPS. Bước tiếp theo là cho phép người dùng **đính kèm file** vào mỗi todo, ví dụ ảnh chụp hoá đơn hay một file PDF. Câu hỏi đầu tiên là: lưu file ở đâu?

Cách quen thuộc trên VPS là ghi file vào một thư mục trên ổ đĩa của máy, ví dụ `/var/data/uploads`. Trên kiến trúc hiện tại, cách này không ổn. Auto Scaling Group (Bài 18) có thể xoá một máy bất cứ lúc nào và tạo máy mới, file nằm trên ổ của máy cũ sẽ mất theo. Có hai máy cùng chạy sau ALB, nên file người dùng tải lên máy A thì máy B không thấy. Ổ EBS còn có dung lượng cố định, đầy thì phải tự mở rộng.

Thứ ta cần là một chỗ lưu file **nằm ngoài các máy chạy app**, mọi máy đều đọc ghi được, không bao giờ đầy, và không mất dữ liệu khi một máy chết. Trên AWS, đó là **S3** (Simple Storage Service). Bài này là phần đầu trong ba bài về S3: ta tìm hiểu các khái niệm cơ bản (bucket, object, key), tạo bucket bằng console, CLI và Terraform, thử các **storage class** để thấy chỗ khác nhau giữa lưu rẻ và lấy nhanh, và bật **versioning** để lấy lại được file bị ghi đè hay xoá nhầm.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu S3 khác ổ đĩa ở chỗ nào; tạo bucket trên console và giải thích từng ô của form, kể cả tuỳ chọn mới **account regional namespace**; tải file lên, liệt kê theo prefix và đọc metadata bằng CLI; lưu file ở 7 storage class khác nhau và thấy vì sao không đọc ngay được file ở Glacier; bật versioning, rồi ghi đè, xoá và lấy lại file; làm lại bucket bằng Terraform.
> - **Thời gian:** khoảng 45 phút.
> - **Chi phí:** gần như **0**. Vài file nhỏ vài KB, lưu trong vài giờ, tính ra không tới 0,01 USD. Bài này không dùng ALB hay máy EC2.
> - **Cần có:** AWS CLI đã đăng nhập profile `admin` (Bài 3) và Terraform.
> - **Đề thi SAA-C03:** S3 là một trong những dịch vụ được hỏi nhiều nhất, thuộc cả D1, D2, D3 và D4. Bài này phủ phần hay gặp nhất: chọn storage class theo tần suất truy cập và thời gian lấy dữ liệu, thời gian lưu tối thiểu của từng class, versioning và delete marker, cùng các giới hạn cơ bản (kích thước object, tên bucket).

> **Thuật ngữ trong bài**
> - **Object storage**: kiểu lưu trữ mà mỗi file là một "object" trọn vẹn, được đọc ghi qua API HTTP theo tên, chứ không phải gắn vào máy như một ổ đĩa.
> - **Bucket**: cái thùng chứa object. Mỗi bucket nằm ở một region, có tên riêng và cấu hình riêng (quyền, mã hoá, versioning...).
> - **Object**: một file lưu trong bucket, gồm nội dung, **metadata** (thông tin đi kèm như kiểu file, ngày sửa) và một **key**.
> - **Key**: tên đầy đủ của object trong bucket, ví dụ `attachments/todo-1/hoa-don.txt`.
> - **Prefix**: phần đầu của key, ví dụ `attachments/todo-1/`. S3 không có thư mục thật; "thư mục" chỉ là các key có chung prefix.
> - **Storage class**: "hạng lưu trữ" của từng object. Hạng rẻ hơn thì lưu rẻ hơn nhưng lấy ra đắt hơn hay chậm hơn.
> - **Versioning**: tính năng giữ lại mọi phiên bản cũ của object khi bị ghi đè hay bị xoá.
> - **ETag**: một chuỗi đại diện cho nội dung object. Với object tải lên một lần, nó chính là mã MD5 của nội dung.

#### 1. S3 là gì

Trước khi tạo bucket, cần hiểu S3 khác ổ đĩa ở những điểm nào, vì những khác biệt này quyết định cách app làm việc với nó. Người mới hay hình dung S3 như "một ổ cứng trên mạng", và từ đó viết code theo kiểu mở file, sửa vài dòng, đóng file. S3 không làm việc theo cách đó.

##### 1.1. S3, EBS và EFS

AWS có ba kiểu lưu trữ chính cho dữ liệu của app. Ta đã gặp EBS và EFS ở Bài 14; bảng dưới đặt S3 cạnh hai dịch vụ đó để thấy rõ chỗ khác nhau:

| | EBS (Bài 14) | EFS (Bài 14) | S3 (bài này) |
|---|---|---|---|
| Là gì | Ổ đĩa gắn vào **một** máy EC2 | Thư mục dùng chung qua mạng (NFS) cho nhiều máy | Kho object, đọc ghi qua API HTTPS |
| Cách app dùng | Đọc ghi file như ổ đĩa thường | Đọc ghi file như ổ đĩa thường, nhiều máy cùng lúc | Gọi API: `PutObject`, `GetObject`, `DeleteObject`... |
| Sửa một phần file | Được | Được | **Không**, phải ghi lại cả object |
| Dung lượng | Cố định, tự mở rộng khi cần | Tự co giãn | Không giới hạn tổng; mỗi object tối đa 5 TB |
| Phạm vi | Một AZ | Nhiều AZ trong một region | Nhiều AZ trong một region (trừ các class một AZ) |
| Hợp với | Ổ hệ điều hành, database tự quản | Nhiều máy cần chung một thư mục | File người dùng tải lên, ảnh, backup, log, website tĩnh |

Điểm quan trọng nhất của bảng là dòng "Sửa một phần file". Với S3, mỗi lần ghi là ghi **cả object**. Muốn sửa một dòng trong file log thì phải tải cả file về, sửa, rồi tải cả file lên lại. Vì vậy S3 hợp với những file được ghi một lần và đọc nhiều lần, như file đính kèm của todo app, chứ không hợp làm nơi chạy database.

Đổi lại, S3 có những thứ mà ổ đĩa không có. AWS thiết kế S3 Standard với độ bền dữ liệu **99,999999999%** ("11 số 9"), bằng cách tự chép mỗi object ra ít nhất ba AZ. Mọi máy, mọi dịch vụ ở bất kỳ đâu đều đọc được object qua HTTPS nếu có quyền. Và bạn không bao giờ phải lo ổ đầy.

##### 1.2. Bucket, object và key

Dữ liệu trong S3 được tổ chức theo hai tầng: **bucket** chứa **object**. Bucket giống một ổ đĩa riêng của app, còn object là từng file trong đó. Có ba điểm về bucket cần nhớ ngay từ đầu:

- Bucket thuộc về **một region**, và dữ liệu của nó không rời region đó trừ khi bạn cấu hình sao chép (Bài 25). Bucket của lab nằm ở Singapore.
- Cấu hình như quyền truy cập, mã hoá, versioning được đặt **theo bucket**. Vì vậy, dữ liệu có yêu cầu khác nhau thường được để ở các bucket khác nhau.
- Mỗi tài khoản có hạn mức mặc định khá lớn về số bucket, nhưng bạn nên dùng ít bucket và tổ chức dữ liệu bằng key, thay vì tạo một bucket cho mỗi người dùng.

Mỗi object gồm ba phần: **key** (tên), **nội dung** (dãy byte, từ 0 byte tới 5 TB), và **metadata** (thông tin đi kèm như `Content-Type`, ngày sửa cuối, cùng metadata tự đặt của bạn). Khi bật versioning, object còn có thêm **version ID**.

Điều làm người mới bối rối nhất là S3 **không có thư mục**. Bên trong một bucket, mọi object nằm ngang hàng nhau, và key `attachments/todo-1/hoa-don.txt` chỉ là **một chuỗi** có chứa dấu `/`. Console và CLI hiển thị `attachments/` như một thư mục chỉ để bạn dễ nhìn: chúng gom các key có chung phần đầu (prefix) lại. Mục 4 sẽ cho thấy điều này qua kết quả của API.

##### 1.3. Tên bucket và namespace

Tên bucket có luật riêng: từ 3 tới 63 ký tự, chỉ gồm chữ thường, số, dấu chấm và dấu gạch ngang, bắt đầu và kết thúc bằng chữ hay số. Tên bucket còn xuất hiện trong URL của object (`https://<bucket>.s3.<region>.amazonaws.com/<key>`), nên không đổi được sau khi tạo.

Điểm khó chịu nhất từ trước tới nay là tên bucket phải **không trùng với bất kỳ ai trên toàn thế giới**. Nếu người khác đã tạo bucket `todo-files`, bạn không thể dùng tên đó nữa, kể cả khi họ ở tài khoản và region khác. Mục 4.1 sẽ thử và nhận đúng lỗi này. Hệ quả là người ta hay thêm số ngẫu nhiên hay tên công ty vào tên bucket. Tệ hơn, nếu bạn xoá một bucket mà code hay cấu hình ở đâu đó vẫn ghi dữ liệu vào tên cũ, người khác có thể tạo bucket cùng tên và nhận dữ liệu đó (giống chuyện dangling NS ở Bài 20).

Để giải quyết, S3 hiện có hai **namespace** (không gian tên) cho bucket thường:

| Namespace | Tên bucket trông thế nào | Ai tạo được tên đó |
|---|---|---|
| **Global namespace** (cách cũ) | Tên tuỳ ý, ví dụ `todo-files-abc123` | Ai tạo trước thì được |
| **Account regional namespace** (console ghi recommended) | `<prefix bạn chọn>-<account ID>-<region>-an`, ví dụ `todo-files-111122223333-ap-southeast-1-an` | Chỉ tài khoản có đúng account ID đó, ở đúng region đó |

Với account regional namespace, bạn chỉ chọn phần đầu (prefix), còn AWS bắt buộc phần đuôi chứa account ID và region của bạn. Nhờ vậy, tên không bao giờ bị người khác chiếm trước, và bucket bị xoá cũng không thể bị người ngoài tạo lại. Bài này dùng namespace mới cho mọi bucket của lab.

#### 2. Chuẩn bị

Bài này chỉ cần CLI đã đăng nhập. Đặt sẵn các biến dùng cho cả bài: account ID (lấy từ AWS, để khỏi gõ tay) và tên bucket sẽ tạo trên console ở mục 3:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
ACC=$(aws sts get-caller-identity --query Account --output text)
B=todo-files-${ACC}-ap-southeast-1-an
```

Tạo vài file mẫu đóng vai file đính kèm của todo: một file ghi chú ở gốc, một hoá đơn của todo số 1 và một ảnh chụp của todo số 2:

```bash
mkdir -p files/attachments/todo-1 files/attachments/todo-2
printf 'Ghi chu cho todo app\n' > files/notes.txt
printf 'Hoa don dien thang 11: 350.000 VND\n' > files/attachments/todo-1/hoa-don.txt
cp ~/Pictures/anh-chup.jpg files/attachments/todo-2/anh-chup.jpg   # ảnh bất kỳ
```

#### 3. Tạo bucket trên console

Ta tạo bucket đầu tiên trên console để đi qua từng ô của form. Phần lớn giá trị mặc định đã an toàn và hợp lý, nhưng hiểu ý nghĩa của chúng sẽ giúp bạn biết khi nào cần đổi, và đọc hiểu cấu hình bucket của người khác.

##### 3.1. Form Create bucket

Mở **S3 → Buckets → Create bucket**. Phần đầu của form chọn loại bucket, namespace và tên:

![Form Create bucket: Bucket type General purpose; Bucket namespace Account Regional; prefix todo-files; Full bucket name todo-files-111122223333-ap-southeast-1-an]({{ site.baseurl }}/assets/images/post_246/console-01-namespace.jpg)

Chọn **General purpose**, chọn **Account Regional namespace**, rồi gõ `todo-files` vào ô **Bucket name prefix**. Console tự ghép phần đuôi và hiện tên đầy đủ ở dòng **Full bucket name**.

Kéo xuống, phần **Object Ownership** quyết định có dùng ACL (một cơ chế phân quyền cũ của S3) hay không:

![Object Ownership: ACLs disabled (recommended), Bucket owner enforced]({{ site.baseurl }}/assets/images/post_246/console-02-ownership.jpg)

Tiếp theo là **Block Public Access** (để nguyên cả bốn ô đều bật), **Bucket Versioning** (để **Disable**, mục 6 sẽ bật sau để thấy khác biệt), và **Tags** (thêm `Project = aws-lab`). Cuối form là mã hoá mặc định và storage class mặc định:

![Default encryption: SSE-S3, Bucket Key Enable; Default storage class - new: Standard]({{ site.baseurl }}/assets/images/post_246/console-03-encryption-class.jpg)

Bảng dưới giải thích từng ô theo thứ tự trên form. Một số ô (Object Ownership, Block Public Access, Encryption) liên quan tới bảo mật và sẽ được làm kỹ ở Bài 24; ở đây chỉ cần biết chúng làm gì và vì sao để mặc định:

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **AWS Region** | Region của bucket, lấy theo region đang chọn trên console | Asia Pacific (Singapore) | Chọn region gần người dùng hay gần các máy đọc ghi bucket nhất |
| **Bucket type** | **General purpose**: bucket thường, dữ liệu chép ra nhiều AZ, dùng mọi storage class. **Directory**: loại đặc biệt cho S3 Express One Zone, độ trễ rất thấp, dữ liệu ở một AZ | General purpose | Chỉ chọn Directory khi cần độ trễ một chữ số mili giây cho các tác vụ như huấn luyện ML hay phân tích dữ liệu |
| **Bucket namespace** | Global hay Account Regional (mục 1.3) | Account Regional namespace | Chọn Global khi cần tên bucket ngắn, không có account ID, ví dụ bucket dùng làm website tĩnh theo tên miền riêng |
| **Bucket name prefix** | Phần đầu của tên; AWS thêm phần đuôi `-<account ID>-<region>-an` | `todo-files` | |
| **Copy settings from existing bucket** | Chép cấu hình từ một bucket có sẵn | Không dùng | Khi tạo nhiều bucket có cùng cấu hình |
| **Object Ownership** | **ACLs disabled**: mọi object thuộc về tài khoản sở hữu bucket, quyền chỉ đặt bằng policy. **ACLs enabled**: cho phép dùng ACL, object có thể thuộc tài khoản khác | ACLs disabled (Bucket owner enforced) | Gần như không bao giờ; chỉ khi phải tương thích với hệ thống cũ dùng ACL |
| **Block Public Access** | Bốn công tắc chặn mọi cách làm bucket hay object thành công khai | Bật cả bốn | Chỉ tắt khi thật sự cần cho cả internet đọc, và nên dùng CloudFront thay thế (Bài 26) |
| **Bucket Versioning** | Giữ lại các phiên bản cũ khi object bị ghi đè hay xoá | Disable (mục 6 bật sau) | Bật cho mọi bucket chứa dữ liệu quan trọng |
| **Tags** | Nhãn để lọc và tính chi phí | `Project = aws-lab` | |
| **Default encryption** | Cách S3 mã hoá object khi lưu: SSE-S3 (khoá do S3 quản lý), SSE-KMS (khoá trong KMS), DSSE-KMS (mã hoá hai lớp) | SSE-S3 | Cần kiểm soát khoá và ghi log mỗi lần dùng khoá: SSE-KMS (Bài 24) |
| **Bucket Key** | Giảm số lần S3 gọi KMS khi dùng SSE-KMS, giúp giảm chi phí | Enable | Chỉ có tác dụng với SSE-KMS |
| **Default storage class** (mới) | Storage class gán cho object mới nếu lúc tải lên không chỉ định class nào. Hiện chỉ chọn được Standard hay Intelligent-Tiering | Standard | Chọn Intelligent-Tiering khi không đoán được file sẽ được đọc nhiều hay ít (mục 5) |
| **Object Lock** (trong Advanced settings) | Chế độ "ghi một lần, không xoá được" trong một khoảng thời gian | Disable | Dữ liệu phải giữ nguyên vẹn theo luật, ví dụ chứng từ kế toán (Bài 25) |

Bấm **Create bucket**. Console chuyển sang trang của bucket mới, hiện đang trống.

##### 3.2. Xem object trên console

Browser trong lab này không tải được file từ máy lên console, nên tôi tải ba file mẫu bằng CLI (lệnh ở mục 4.2). Trên console, nút **Upload** cho phép kéo thả file hay cả thư mục, cho ra kết quả y hệt. Sau khi tải, mở lại trang bucket:

![Danh sách object: thư mục attachments/ và file notes.txt, Storage class Standard]({{ site.baseurl }}/assets/images/post_246/console-04-objects.jpg)

Console hiện `attachments/` như một thư mục, có biểu tượng thư mục và cột Type ghi **Folder**. Như mục 1.2 đã nói, đây chỉ là cách hiển thị: trong bucket không có object nào tên `attachments/`, chỉ có các object có key bắt đầu bằng `attachments/`.

Bấm vào `attachments/`, rồi `todo-1/`, rồi `hoa-don.txt` để mở trang chi tiết của object:

![Object overview của hoa-don.txt: Size 35.0 B, Key attachments/todo-1/hoa-don.txt, S3 URI, ARN, Entity tag, Object URL]({{ site.baseurl }}/assets/images/post_246/console-05-object-overview.jpg)

Trang này cho thấy một object có những định danh nào. Mỗi định danh dùng ở một nơi khác nhau:

| Định danh | Ví dụ | Dùng ở đâu |
|---|---|---|
| **Key** | `attachments/todo-1/hoa-don.txt` | Trong code và lệnh `s3api`, đi kèm tên bucket |
| **S3 URI** | `s3://todo-files-.../attachments/todo-1/hoa-don.txt` | Lệnh `aws s3 cp`, `aws s3 ls` và nhiều công cụ khác |
| **ARN** | `arn:aws:s3:::todo-files-.../attachments/todo-1/hoa-don.txt` | IAM policy và bucket policy (Bài 24) |
| **Object URL** | `https://todo-files-....s3.ap-southeast-1.amazonaws.com/attachments/todo-1/hoa-don.txt` | Gọi qua HTTPS. Mặc định trả **403**, vì bucket không công khai (mục 8.3) |
| **Entity tag (ETag)** | `553c52a40494d4cb18eff5bbd2ed9575` | So sánh nội dung, kiểm tra file tải lên có bị hỏng không |

#### 4. Làm việc với bucket bằng CLI

CLI có hai nhóm lệnh cho S3, và người mới hay lẫn lộn chúng. `aws s3` là nhóm lệnh "cấp cao", làm việc theo kiểu thư mục quen thuộc (`cp`, `ls`, `sync`, `rm`), tự chia file lớn thành nhiều phần. `aws s3api` là nhóm lệnh "cấp thấp", mỗi lệnh ứng với đúng một API của S3 (`put-object`, `list-objects-v2`, `head-object`...) và cho thấy chính xác S3 trả về gì. Phần này dùng cả hai.

##### 4.1. Tạo bucket và các lỗi về tên

Trước tiên, thử tạo một bucket trong **global namespace** với tên ngắn `todo-files`:

```bash
aws s3api create-bucket --bucket todo-files --create-bucket-configuration LocationConstraint=ap-southeast-1
```

```
aws: [ERROR]: An error occurred (BucketAlreadyExists) when calling the CreateBucket operation: The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.
```

Đúng như mục 1.3 đã nói: một ai đó trên thế giới đã có bucket tên `todo-files`. Giờ chuyển sang account regional namespace. Tham số `--bucket-namespace account-regional` báo cho S3 biết bạn muốn tạo bucket trong namespace của tài khoản. Hai lần thử đầu cố ý sai, để thấy S3 kiểm tra tên ra sao:

```bash
# 1. Thiếu phần đuôi
aws s3api create-bucket --bucket todo-files-cli --bucket-namespace account-regional \
  --create-bucket-configuration LocationConstraint=ap-southeast-1
# 2. Account ID của người khác
aws s3api create-bucket --bucket todo-files-cli-123456789012-ap-southeast-1-an --bucket-namespace account-regional \
  --create-bucket-configuration LocationConstraint=ap-southeast-1
# 3. Đúng
aws s3api create-bucket --bucket todo-files-cli-${ACC}-ap-southeast-1-an --bucket-namespace account-regional \
  --create-bucket-configuration LocationConstraint=ap-southeast-1
```

```
aws: [ERROR]: An error occurred (InvalidNamespaceHeader) when calling the CreateBucket operation: The requested bucket name did not include the account-regional namespace suffix, but the provided x-amz-bucket-namespace header value is account-regional. Specify -[accountId]-[region]-an as the bucket name suffix to create a bucket in your account-regional namespace, or remove the header.

aws: [ERROR]: An error occurred (InvalidBucketNamespace) when calling the CreateBucket operation: The requested bucket is an account-regional namespace bucket, but the requested AWS Account ID '123456789012' does not match the caller's AWS Account ID '111122223333'. Specify the caller's AWS Account ID in the bucket name.

{
    "Location": "/todo-files-cli-111122223333-ap-southeast-1-an",
    "BucketArn": "arn:aws:s3:::todo-files-cli-111122223333-ap-southeast-1-an"
}
```

Lần thứ nhất bị từ chối vì tên thiếu phần đuôi bắt buộc. Lần thứ hai bị từ chối vì account ID trong tên không phải của bạn: đây chính là cơ chế bảo đảm không ai chiếm được tên bucket của bạn. Lần thứ ba thành công. Ngược lại, nếu bạn dùng tên có đuôi `-an` mà quên `--bucket-namespace`, S3 cũng từ chối với lỗi `MissingNamespaceHeader`, nên không thể vô tình tạo nhầm namespace.

Bucket `todo-files-cli-...` chỉ dùng để thử lỗi, nên xoá ngay bằng `aws s3 rb` (remove bucket). Phần còn lại của bài dùng bucket `$B` tạo trên console.

##### 4.2. Tải file lên và liệt kê

`aws s3 cp --recursive` chép cả thư mục `files` lên bucket. Mỗi file thành một object, và đường dẫn tương đối của file thành key:

```bash
aws s3 cp files s3://$B/ --recursive
```

```
upload: files/attachments/todo-1/hoa-don.txt to s3://todo-files-111122223333-ap-southeast-1-an/attachments/todo-1/hoa-don.txt
upload: files/notes.txt to s3://todo-files-111122223333-ap-southeast-1-an/notes.txt
upload: files/attachments/todo-2/anh-chup.jpg to s3://todo-files-111122223333-ap-southeast-1-an/attachments/todo-2/anh-chup.jpg
```

Xem nội dung bucket theo hai cách. Lệnh `ls` thường chỉ hiện một tầng (giống `ls` trên Linux), còn `--recursive` liệt kê mọi object:

```bash
aws s3 ls s3://$B/
aws s3 ls s3://$B/ --recursive --human-readable --summarize
```

```
                           PRE attachments/
2026-12-12 17:11:13         21 notes.txt

2026-12-12 17:11:13   35 Bytes attachments/todo-1/hoa-don.txt
2026-12-12 17:11:13   27.1 KiB attachments/todo-2/anh-chup.jpg
2026-12-12 17:11:13   21 Bytes notes.txt

Total Objects: 3
   Total Size: 27.2 KiB
```

Chữ `PRE` ở lệnh đầu là viết tắt của prefix. Lệnh thứ hai cho thấy rõ bucket chỉ có **3 object**, không có object nào cho "thư mục" `attachments/`, `todo-1/` hay `todo-2/`.

##### 4.3. Prefix và delimiter: "thư mục" được tạo ra thế nào

Để hiểu cách console và `aws s3 ls` dựng ra các "thư mục", hãy gọi thẳng API `ListObjectsV2`. API này có hai tham số quan trọng: `--prefix` chỉ lấy các key bắt đầu bằng một chuỗi, còn `--delimiter` gom các key có chung phần trước dấu phân cách thành một nhóm, gọi là **CommonPrefixes**:

```bash
aws s3api list-objects-v2 --bucket $B --query "Contents[].[Key,Size,StorageClass]" --output text
aws s3api list-objects-v2 --bucket $B --delimiter / --query "{Files:Contents[].Key,Folders:CommonPrefixes[].Prefix}"
aws s3api list-objects-v2 --bucket $B --prefix attachments/ --delimiter / --query "CommonPrefixes[].Prefix"
```

```
attachments/todo-1/hoa-don.txt	35	STANDARD
attachments/todo-2/anh-chup.jpg	27795	STANDARD
notes.txt	21	STANDARD
{
    "Files": [
        "notes.txt"
    ],
    "Folders": [
        "attachments/"
    ]
}
[
    "attachments/todo-1/",
    "attachments/todo-2/"
]
```

Ba lệnh cho ba góc nhìn trên cùng 3 object:

- Không có tham số gì, S3 trả về **danh sách phẳng** của mọi key. Đây là cách S3 thực sự lưu trữ.
- Với `--delimiter /`, S3 cắt mỗi key tại dấu `/` đầu tiên. Key nào không có `/` (như `notes.txt`) nằm trong `Contents`, còn các key có `/` được gom theo phần đầu thành `CommonPrefixes`, ở đây là `attachments/`. Console vẽ mỗi CommonPrefix thành một thư mục.
- Thêm `--prefix attachments/`, S3 chỉ xét các key bắt đầu bằng `attachments/` rồi cắt tiếp tại dấu `/` kế tiếp, cho ra hai "thư mục con". Đây chính là việc console làm khi bạn bấm vào thư mục `attachments/`.

Cách tổ chức này có hệ quả thực tế cho todo app: muốn lấy mọi file đính kèm của todo số 1, app chỉ cần liệt kê với prefix `attachments/todo-1/`. Khi thiết kế key, hãy đặt phần bạn hay lọc theo ở đầu key.

##### 4.4. Metadata và ETag

`head-object` đọc metadata của object mà không tải nội dung về, giống request `HEAD` của HTTP:

```bash
aws s3api head-object --bucket $B --key attachments/todo-1/hoa-don.txt
md5 -q files/attachments/todo-1/hoa-don.txt
```

```
{
    "AcceptRanges": "bytes",
    "LastModified": "2026-12-12T10:11:13+00:00",
    "ContentLength": 35,
    "ETag": "\"553c52a40494d4cb18eff5bbd2ed9575\"",
    "ContentType": "text/plain",
    "ServerSideEncryption": "AES256",
    "Metadata": {}
}
553c52a40494d4cb18eff5bbd2ed9575
```

Kết quả cho thấy vài điều:

- `ContentType` là `text/plain`: `aws s3 cp` tự đoán kiểu file theo đuôi `.txt`, và với ảnh `.jpg` thì là `image/jpeg`. Giá trị này quan trọng khi trình duyệt tải file: sai `Content-Type` thì ảnh có thể bị tải xuống thay vì hiển thị.
- `ServerSideEncryption` là `AES256`, tức object đã được mã hoá bằng SSE-S3 theo cấu hình mặc định của bucket, dù ta không làm gì thêm.
- `ETag` **trùng với MD5** của file trên máy. Đây là cách đơn giản để kiểm tra file tải lên không bị hỏng. Lưu ý quy tắc này chỉ đúng với file tải lên một lần; file lớn tải lên theo nhiều phần (multipart, Bài 25) có ETag dạng khác, kết thúc bằng `-<số phần>`.
- Kết quả không có trường `StorageClass`, vì S3 chỉ trả trường này khi class khác `STANDARD`.

#### 5. Storage class: lưu rẻ hay lấy nhanh

Không phải file nào cũng được đọc thường xuyên như nhau. Ảnh đại diện của người dùng được tải mỗi lần mở app; hoá đơn của năm ngoái có lẽ cả năm không ai mở; còn bản backup database chỉ được đọc khi có sự cố. Trả cùng một mức giá lưu trữ cho ba loại dữ liệu này là lãng phí. S3 giải quyết bằng **storage class**: mỗi object có một hạng, hạng nào lưu càng rẻ thì lấy ra càng đắt hoặc càng chậm.

##### 5.1. Các storage class

Bảng dưới tóm tắt các class của bucket General purpose. Phần lớn câu hỏi về S3 trong đề thi xoay quanh đúng bảng này:

| Class | Dùng khi | Lấy dữ liệu | Thời gian lưu tối thiểu | Số AZ |
|---|---|---|---|---|
| **S3 Standard** | Dữ liệu đọc thường xuyên | Ngay, không tốn phí lấy | Không | ≥ 3 |
| **S3 Intelligent-Tiering** | Không đoán được tần suất đọc | Ngay (ở các tầng truy cập thường xuyên) | Không; có phí theo dõi mỗi object | ≥ 3 |
| **S3 Standard-IA** (Infrequent Access) | Đọc ít, khoảng vài lần mỗi tháng trở xuống, nhưng cần lấy ngay | Ngay, tốn phí theo GB lấy ra | 30 ngày | ≥ 3 |
| **S3 One Zone-IA** | Như Standard-IA nhưng chấp nhận mất dữ liệu nếu một AZ gặp sự cố, ví dụ bản sao phụ dựng lại được | Ngay, tốn phí lấy | 30 ngày | 1 |
| **S3 Glacier Instant Retrieval** | Lưu trữ lâu dài, đọc khoảng một lần mỗi quý, cần lấy ngay | Ngay, phí lấy cao hơn IA | 90 ngày | ≥ 3 |
| **S3 Glacier Flexible Retrieval** (tên cũ: Glacier) | Lưu trữ, chấp nhận chờ vài phút tới vài giờ | Phải **restore** trước: Expedited 1–5 phút, Standard 3–5 giờ, Bulk 5–12 giờ | 90 ngày | ≥ 3 |
| **S3 Glacier Deep Archive** | Lưu trữ nhiều năm theo luật, gần như không đọc | Phải **restore** trước: Standard tới 12 giờ, Bulk tới 48 giờ | 180 ngày | ≥ 3 |
| **S3 Express One Zone** | Độ trễ cực thấp, chỉ dùng với Directory bucket | Ngay | Không | 1 |

Có hai khái niệm trong bảng cần nói rõ, vì chúng quyết định chi phí thật:

- **Thời gian lưu tối thiểu:** nếu bạn xoá hay chuyển một object Standard-IA sau 10 ngày, S3 vẫn tính tiền đủ 30 ngày. Vì vậy, đừng đưa vào IA hay Glacier những file có thể bị xoá sớm.
- **Kích thước tối thiểu tính tiền:** các class IA và Glacier Instant Retrieval tính mỗi object tối thiểu 128 KB. Lưu hàng triệu file nhỏ vài KB ở Standard-IA có thể **đắt hơn** ở Standard. Intelligent-Tiering cũng không chuyển các object nhỏ hơn 128 KB sang tầng rẻ.

Một cách nhớ đơn giản: tiền lưu càng rẻ khi đi từ trên xuống dưới bảng, còn tiền lấy ra và thời gian chờ thì tăng dần. Nếu không chắc, hãy để Standard cho dữ liệu mới, rồi dùng lifecycle (Bài 25) tự chuyển dữ liệu cũ sang class rẻ hơn, hoặc dùng Intelligent-Tiering để S3 tự quyết định.

##### 5.2. Lưu cùng một file ở 6 class

Cách tốt nhất để thấy sự khác nhau là thử thật. Lệnh dưới tải cùng file hoá đơn lên 6 lần, mỗi lần với một `--storage-class` khác nhau, rồi liệt kê lại:

```bash
for c in STANDARD_IA ONEZONE_IA INTELLIGENT_TIERING GLACIER_IR GLACIER DEEP_ARCHIVE; do
  aws s3 cp files/attachments/todo-1/hoa-don.txt s3://$B/classes/$c.txt --storage-class $c --only-show-errors
done
aws s3api list-objects-v2 --bucket $B --prefix classes/ --query "Contents[].[Key,StorageClass]" --output text
```

```
classes/DEEP_ARCHIVE.txt	DEEP_ARCHIVE
classes/GLACIER.txt	GLACIER
classes/GLACIER_IR.txt	GLACIER_IR
classes/INTELLIGENT_TIERING.txt	INTELLIGENT_TIERING
classes/ONEZONE_IA.txt	ONEZONE_IA
classes/STANDARD_IA.txt	STANDARD_IA
```

Việc ghi vào class nào cũng giống nhau và tức thì. Khác biệt chỉ lộ ra khi **đọc**. Thử đọc file ở Glacier Instant Retrieval, rồi ở Glacier Flexible Retrieval và Deep Archive:

```bash
aws s3 cp s3://$B/classes/GLACIER_IR.txt -
aws s3 cp s3://$B/classes/GLACIER.txt -
aws s3api get-object --bucket $B --key classes/DEEP_ARCHIVE.txt /dev/null
```

```
Hoa don dien thang 11: 350.000 VND
download failed: s3://todo-files-111122223333-ap-southeast-1-an/classes/GLACIER.txt to - An error occurred (InvalidObjectState) when calling the GetObject operation: The operation is not valid for the object's storage class

aws: [ERROR]: An error occurred (InvalidObjectState) when calling the GetObject operation: The operation is not valid for the object's storage class

Additional error details:
StorageClass: DEEP_ARCHIVE
```

File ở Glacier Instant Retrieval đọc được ngay, đúng như tên gọi. Nhưng hai class còn lại trả lỗi `InvalidObjectState`: dữ liệu ở đó không đọc trực tiếp được. Đây là chỗ người mới hay bị bất ngờ khi lần đầu cần lấy lại một file backup cũ.

##### 5.3. Restore một object ở Glacier

Muốn đọc object ở Glacier Flexible Retrieval hay Deep Archive, bạn phải gửi yêu cầu **restore**. S3 sẽ tạo một **bản sao tạm** của object ở dạng đọc được, giữ trong số ngày bạn chọn. Object gốc vẫn nằm nguyên ở Glacier. Yêu cầu dưới đây chọn tier `Standard` (3–5 giờ) và giữ bản sao 1 ngày:

```bash
aws s3api restore-object --bucket $B --key classes/GLACIER.txt \
  --restore-request '{"Days":1,"GlacierJobParameters":{"Tier":"Standard"}}'
aws s3api head-object --bucket $B --key classes/GLACIER.txt --query "{StorageClass:StorageClass,Restore:Restore}"
```

```
{
    "StorageClass": "GLACIER",
    "Restore": "ongoing-request=\"true\""
}
```

Trường `Restore` có giá trị `ongoing-request="true"`, nghĩa là S3 đang xử lý. Tôi gửi yêu cầu lúc 17:12 rồi hỏi lại định kỳ:

```bash
# 17:44, hơn 30 phút sau khi gửi yêu cầu
aws s3api head-object --bucket $B --key classes/GLACIER.txt --query "{StorageClass:StorageClass,Restore:Restore}"
```

```
{
    "StorageClass": "GLACIER",
    "Restore": "ongoing-request=\"true\""
}
```

Sau hơn 30 phút, yêu cầu vẫn đang chạy, đúng với mức 3–5 giờ của tier Standard. S3 cho phép **nâng tier** của một yêu cầu restore đang chạy bằng cách gửi lại `restore-object` với tier nhanh hơn. Tôi gửi lại với tier `Expedited` (1–5 phút, phí cao hơn nhưng với một file 35 byte chỉ khoảng một cent):

```bash
aws s3api restore-object --bucket $B --key classes/GLACIER.txt \
  --restore-request '{"Days":1,"GlacierJobParameters":{"Tier":"Expedited"}}'
# khoảng 2 phút sau
aws s3api head-object --bucket $B --key classes/GLACIER.txt --query "{StorageClass:StorageClass,Restore:Restore}"
aws s3 cp s3://$B/classes/GLACIER.txt -
```

```
{
    "StorageClass": "GLACIER",
    "Restore": "ongoing-request=\"false\", expiry-date=\"Mon, 14 Dec 2026 00:00:00 GMT\""
}
Hoa don dien thang 11: 350.000 VND
```

Chưa tới 2 phút sau, `ongoing-request` chuyển thành `false` và có thêm `expiry-date`: bản sao tạm đã sẵn sàng, và sẽ bị xoá vào nửa đêm UTC sau 1 ngày (cách làm tròn giống lifecycle). Giờ đọc file thành công. Để ý rằng `StorageClass` vẫn là `GLACIER`: object gốc không rời Glacier, ta chỉ đang đọc bản sao tạm. Muốn đưa object về Standard lâu dài, phải chép nó sang chính nó (hoặc key khác) với `--storage-class STANDARD` trong lúc bản sao tạm còn hiệu lực.

Ba tier restore khác nhau ở tốc độ và giá. **Expedited** (1–5 phút) đắt nhất, dùng khi cần gấp một vài file. **Standard** là mặc định. **Bulk** rẻ nhất, dùng khi cần lấy lại lượng lớn dữ liệu mà không vội. Deep Archive không có Expedited.

#### 6. Versioning: lấy lại file bị ghi đè hay xoá nhầm

Một lỗi trong code, một người dùng bấm nhầm, hay một script dọn dẹp chạy sai prefix đều có thể ghi đè hay xoá file của người dùng. Với một bucket bình thường, dữ liệu đó mất hẳn: S3 không có thùng rác. **Versioning** là lưới an toàn cho tình huống này. Phần này cho thấy chuyện gì xảy ra khi chưa bật versioning, rồi bật nó lên và thử ghi đè, xoá và lấy lại.

##### 6.1. Khi chưa bật versioning

Bucket được tạo với versioning ở trạng thái Disable. Ghi đè `notes.txt` bằng nội dung mới, rồi đọc lại:

```bash
aws s3api get-bucket-versioning --bucket $B
echo "Ghi chu ban 2" | aws s3 cp - s3://$B/notes.txt
aws s3 cp s3://$B/notes.txt -
aws s3api list-object-versions --bucket $B --prefix notes.txt --query "Versions[].[Key,VersionId,IsLatest]" --output text
```

```
Ghi chu ban 2
notes.txt	null	True
```

Lệnh `get-bucket-versioning` không in gì, nghĩa là versioning chưa từng được bật. Nội dung cũ ("Ghi chu cho todo app") đã mất hẳn, và object chỉ có đúng một phiên bản với version ID là `null`. Không có cách nào lấy lại nội dung cũ.

##### 6.2. Bật versioning, ghi đè và xoá

Bật versioning, rồi ghi đè `notes.txt` thêm hai lần:

```bash
aws s3api put-bucket-versioning --bucket $B --versioning-configuration Status=Enabled
echo "Ghi chu ban 3" | aws s3 cp - s3://$B/notes.txt
echo "Ghi chu ban 4" | aws s3 cp - s3://$B/notes.txt
aws s3api list-object-versions --bucket $B --prefix notes.txt \
  --query "Versions[].[VersionId,IsLatest,LastModified,Size]" --output text
```

```
HVzA3qiR3V2suFN4wrkrhXZVpgdelCfk	True	2026-12-12T10:12:32+00:00	14
B0Zf04LFqujOdyMug99UsYF7obA2Zq7u	False	2026-12-12T10:12:31+00:00	14
null	False	2026-12-12T10:12:15+00:00	14
```

Giờ `notes.txt` có **ba phiên bản**. Phiên bản mới nhất (`IsLatest` là `True`) là "ban 4". Hai phiên bản cũ vẫn còn đó: "ban 3" có version ID ngẫu nhiên, còn "ban 2" giữ version ID `null` vì nó được ghi trước khi bật versioning. Bật versioning không tạo phiên bản cho dữ liệu đã có, mà chỉ bắt đầu giữ lại kể từ lúc bật.

Tiếp theo, xoá object theo cách thông thường:

```bash
aws s3 rm s3://$B/notes.txt
aws s3 ls s3://$B/
aws s3api get-object --bucket $B --key notes.txt /dev/null
aws s3api list-object-versions --bucket $B --prefix notes.txt \
  --query "{Versions:Versions[].[VersionId,IsLatest],DeleteMarkers:DeleteMarkers[].[VersionId,IsLatest]}"
```

```
delete: s3://todo-files-111122223333-ap-southeast-1-an/notes.txt
                           PRE attachments/
                           PRE classes/

aws: [ERROR]: An error occurred (NoSuchKey) when calling the GetObject operation: The specified key does not exist.
{
    "Versions": [
        [
            "HVzA3qiR3V2suFN4wrkrhXZVpgdelCfk",
            false
        ],
        [
            "B0Zf04LFqujOdyMug99UsYF7obA2Zq7u",
            false
        ],
        [
            "null",
            false
        ]
    ],
    "DeleteMarkers": [
        [
            "R8BeDe1dR4W3crWhxMSnlN38Xqb3z6Ql",
            true
        ]
    ]
}
```

Nhìn từ bên ngoài, `notes.txt` đã bị xoá: `ls` không còn thấy nó, và `get-object` báo `NoSuchKey`. Nhưng `list-object-versions` cho thấy sự thật: cả ba phiên bản vẫn còn nguyên. Lệnh xoá chỉ thêm một thứ gọi là **delete marker** (dấu xoá) và biến nó thành phiên bản mới nhất. Khi ai đó đọc object mà không chỉ định version, S3 thấy phiên bản mới nhất là một dấu xoá, nên trả về "không tồn tại".

##### 6.3. Đọc phiên bản cũ và lấy lại file

Vì mọi phiên bản vẫn còn, ta có thể đọc bất kỳ phiên bản nào bằng `--version-id`:

```bash
aws s3api get-object --bucket $B --key notes.txt --version-id null /dev/stdout --query VersionId
aws s3api get-object --bucket $B --key notes.txt --version-id B0Zf04LFqujOdyMug99UsYF7obA2Zq7u /dev/stdout --query VersionId
```

```
Ghi chu ban 2
"null"
Ghi chu ban 3
"B0Zf04LFqujOdyMug99UsYF7obA2Zq7u"
```

Để "huỷ xoá" `notes.txt`, ta xoá chính cái delete marker. Khi delete marker biến mất, phiên bản ngay trước nó ("ban 4") lại thành phiên bản mới nhất:

```bash
aws s3api delete-object --bucket $B --key notes.txt --version-id R8BeDe1dR4W3crWhxMSnlN38Xqb3z6Ql
aws s3 cp s3://$B/notes.txt -
```

```
{
    "DeleteMarker": true,
    "VersionId": "R8BeDe1dR4W3crWhxMSnlN38Xqb3z6Ql"
}
Ghi chu ban 4
```

File đã trở lại. Cần phân biệt rõ hai kiểu xoá trong một bucket có versioning:

- Xoá **không** kèm `--version-id` (như `aws s3 rm` hay nút Delete thông thường trên console): chỉ thêm delete marker. Lấy lại được.
- Xoá **có** kèm `--version-id`: xoá vĩnh viễn đúng phiên bản đó. **Không** lấy lại được.

Thử xoá vĩnh viễn phiên bản "ban 3":

```bash
aws s3api delete-object --bucket $B --key notes.txt --version-id B0Zf04LFqujOdyMug99UsYF7obA2Zq7u
aws s3api list-object-versions --bucket $B --prefix notes.txt --query "Versions[].[VersionId,IsLatest]" --output text
```

```
{
    "VersionId": "B0Zf04LFqujOdyMug99UsYF7obA2Zq7u"
}
HVzA3qiR3V2suFN4wrkrhXZVpgdelCfk	True
null	False
```

Lần này kết quả không có `"DeleteMarker": true`, và phiên bản "ban 3" đã biến mất khỏi danh sách. Vì xoá theo version ID là không thể đảo ngược, trong thực tế bạn nên giới hạn quyền `s3:DeleteObjectVersion` chỉ cho rất ít người (Bài 24), và có thể bật thêm **MFA Delete** để bắt buộc nhập mã MFA khi xoá phiên bản.

Trên console, công tắc **Show versions** ở trang bucket hiện mọi phiên bản của mỗi object:

![Show versions: notes.txt có hai phiên bản, version null mới nhất và version HVzA3qiR... cũ hơn]({{ site.baseurl }}/assets/images/post_246/console-06-versions.jpg)

(Ảnh chụp sau mục 6.4, nên phiên bản mới nhất là `null`.)

##### 6.4. Suspended: tắt versioning không giống như chưa bật

Một khi đã bật versioning, bạn **không thể** đưa bucket về trạng thái chưa bật. Thử đặt `Status=Disabled` sẽ bị từ chối; chỉ có thể chuyển sang **Suspended** (tạm dừng). Ở trạng thái Suspended, mỗi lần ghi đè sẽ ghi vào phiên bản có ID `null`, và **thay thế** phiên bản `null` cũ:

```bash
aws s3api put-bucket-versioning --bucket $B --versioning-configuration Status=Suspended
echo "Ghi chu ban 5" | aws s3 cp - s3://$B/notes.txt
echo "Ghi chu ban 6" | aws s3 cp - s3://$B/notes.txt
aws s3api list-object-versions --bucket $B --prefix notes.txt --query "Versions[].[VersionId,IsLatest,Size]" --output text
aws s3 cp s3://$B/notes.txt -
aws s3api put-bucket-versioning --bucket $B --versioning-configuration Status=Enabled
aws s3api put-bucket-versioning --bucket $B --versioning-configuration Status=Disabled
```

```
null	True	14
HVzA3qiR3V2suFN4wrkrhXZVpgdelCfk	False	14
Ghi chu ban 6

aws: [ERROR]: An error occurred (MalformedXML) when calling the PutBucketVersioning operation: The XML you provided was not well-formed or did not validate against our published schema
```

Sau hai lần ghi khi Suspended, `notes.txt` vẫn chỉ có hai phiên bản. Phiên bản `null` giờ là "ban 6": "ban 2" (phiên bản `null` trước đó) và "ban 5" đều đã bị thay thế và mất hẳn. Phiên bản "ban 4" được tạo lúc versioning còn bật nên vẫn được giữ. Dòng cuối cho thấy S3 không chấp nhận giá trị `Disabled`.

##### 6.5. Versioning tốn tiền thế nào

Mỗi phiên bản là một bản lưu đầy đủ, và S3 tính tiền lưu trữ cho **mọi phiên bản**, kể cả các phiên bản bị che sau delete marker. Một file 10 MB bị ghi đè 100 lần chiếm 1 GB. Vì vậy, versioning thường đi kèm một **lifecycle rule** tự xoá các phiên bản cũ sau một số ngày, ví dụ giữ 30 ngày để kịp phát hiện xoá nhầm. Bài 25 sẽ làm phần này. Versioning cũng là điều kiện bắt buộc của replication và Object Lock.

#### 7. Làm bằng Terraform

Phần này tạo một bucket thứ hai bằng Terraform, với cấu hình tương đương bucket console nhưng bật versioning ngay từ đầu. Stack mới tên `infra/s3`; các file `versions.tf` và `providers.tf` chép từ `infra/asg` (provider AWS `~> 6.0`, `default_tags` gắn `Project = aws-lab`).

##### 7.1. Code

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

variable "bucket_prefix" {
  description = "Phần đầu tên bucket; AWS tự thêm đuôi -<account>-<region>-an"
  type        = string
  default     = "todo-tf-files"
}
```

Trong AWS provider, cấu hình của bucket được tách thành nhiều resource riêng (`aws_s3_bucket_versioning`, `aws_s3_bucket_public_access_block`...), mỗi resource ứng với một phần cấu hình. `main.tf`:

```hcl
data "aws_caller_identity" "me" {}

locals {
  # Bucket trong account regional namespace: <prefix>-<account ID>-<region>-an
  bucket_name = "${var.bucket_prefix}-${data.aws_caller_identity.me.account_id}-${var.region}-an"
}

resource "aws_s3_bucket" "files" {
  bucket           = local.bucket_name
  bucket_namespace = "account-regional"

  # Lab: cho phép terraform destroy xoá luôn mọi object và version còn trong bucket.
  # Bucket thật chứa dữ liệu thì để false.
  force_destroy = true

  tags = { Name = "todo-tf-files" }
}

resource "aws_s3_bucket_versioning" "files" {
  bucket = aws_s3_bucket.files.id

  versioning_configuration {
    status = "Enabled"
  }
}

# Ba khối dưới đây ghi rõ các giá trị mặc định của bucket mới,
# để đọc code là biết bucket được cấu hình thế nào.
resource "aws_s3_bucket_ownership_controls" "files" {
  bucket = aws_s3_bucket.files.id

  rule {
    object_ownership = "BucketOwnerEnforced" # tắt ACL
  }
}

resource "aws_s3_bucket_public_access_block" "files" {
  bucket = aws_s3_bucket.files.id

  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "files" {
  bucket = aws_s3_bucket.files.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256" # SSE-S3
    }
  }
}

# Một object mẫu, để thấy Terraform cũng tải được file lên S3.
resource "aws_s3_object" "readme" {
  bucket        = aws_s3_bucket.files.id
  key           = "docs/README.txt"
  content       = "Bucket chua file dinh kem cua todo app\n"
  content_type  = "text/plain"
  storage_class = "STANDARD_IA"

  # Ghi object sau khi bật versioning, để object có version ID ngay từ đầu.
  depends_on = [aws_s3_bucket_versioning.files]
}
```

`outputs.tf`:

```hcl
output "bucket" { value = aws_s3_bucket.files.bucket }
output "bucket_arn" { value = aws_s3_bucket.files.arn }
output "bucket_regional_domain_name" { value = aws_s3_bucket.files.bucket_regional_domain_name }
output "readme_version_id" { value = aws_s3_object.readme.version_id }
```

Vài điểm trong code đáng giải thích:

| Khối | Vai trò | Ghi chú |
|---|---|---|
| `bucket_namespace = "account-regional"` | Tạo bucket trong account regional namespace | Tương đương `--bucket-namespace` của CLI. Tên vẫn phải tự ghép đủ đuôi, nên dùng `aws_caller_identity` để lấy account ID |
| `force_destroy = true` | Cho phép `destroy` xoá bucket dù còn object | Mặc định là `false`: Terraform từ chối xoá bucket còn dữ liệu. Chỉ bật cho lab |
| `aws_s3_bucket_versioning` | Bật versioning | Muốn tạm dừng thì đổi thành `Suspended`, không đổi được về `Disabled` |
| Ownership, public access block, encryption | Ghi rõ các giá trị mặc định | Không viết thì bucket vẫn có các giá trị này, nhưng viết ra giúp người đọc code biết chắc |
| `aws_s3_object` | Tải một object lên | Hợp với file cấu hình nhỏ; không dùng Terraform để quản lý dữ liệu của người dùng |
| `depends_on` | Ghi object sau khi bật versioning | Nếu không, object có thể được ghi trước và nhận version ID `null` |

##### 7.2. Plan và apply

```bash
cd infra/s3
terraform init
terraform plan -out tfplan
```

```
  # aws_s3_bucket.files will be created
      + bucket_namespace            = "account-regional"
  # aws_s3_bucket_ownership_controls.files will be created
  # aws_s3_bucket_public_access_block.files will be created
  # aws_s3_bucket_server_side_encryption_configuration.files will be created
  # aws_s3_bucket_versioning.files will be created
  # aws_s3_object.readme will be created
Plan: 6 to add, 0 to change, 0 to destroy.
```

```bash
terraform apply tfplan
```

```
aws_s3_bucket.files: Creation complete after 2s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_bucket_ownership_controls.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_bucket_public_access_block.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_bucket_server_side_encryption_configuration.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_bucket_versioning.files: Creation complete after 2s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_object.readme: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an/docs/README.txt]
Apply complete! Resources: 6 added, 0 changed, 0 destroyed.
Outputs:
bucket = "todo-tf-files-111122223333-ap-southeast-1-an"
bucket_arn = "arn:aws:s3:::todo-tf-files-111122223333-ap-southeast-1-an"
bucket_regional_domain_name = "todo-tf-files-111122223333-ap-southeast-1-an.s3.ap-southeast-1.amazonaws.com"
readme_version_id = "uwdwogI9hI3gA_Rt.bnA9OMd2FjrrFFo"
```

Bucket và các cấu hình được tạo trong vài giây. Object `docs/README.txt` có version ID thật (không phải `null`), chứng tỏ nó được ghi sau khi versioning đã bật nhờ `depends_on`.

#### 8. Kiểm tra: bucket có đúng không

Phần kiểm tra đi qua ba mức như các bài trước: đọc lại cấu hình, hỏi AWS, và thử truy cập thật từ bên ngoài.

##### 8.1. Đọc lại cấu hình

Các lệnh `get-bucket-*` đọc từng phần cấu hình của bucket console. Lệnh cuối kiểm tra bucket Terraform không bị lệch so với code:

```bash
aws s3api get-bucket-versioning --bucket $B --query Status --output text
aws s3api get-bucket-encryption --bucket $B \
  --query "ServerSideEncryptionConfiguration.Rules[0].{Algo:ApplyServerSideEncryptionByDefault.SSEAlgorithm,BucketKey:BucketKeyEnabled}"
aws s3api get-public-access-block --bucket $B --query PublicAccessBlockConfiguration
aws s3api get-bucket-ownership-controls --bucket $B --query "OwnershipControls.Rules[0].ObjectOwnership" --output text
aws s3api get-bucket-tagging --bucket $B --query TagSet --output text
terraform -chdir=infra/s3 plan -detailed-exitcode >/dev/null; echo "plan exit=$?"
```

```
Enabled
{
    "Algo": "AES256",
    "BucketKey": true
}
{
    "BlockPublicAcls": true,
    "IgnorePublicAcls": true,
    "BlockPublicPolicy": true,
    "RestrictPublicBuckets": true
}
BucketOwnerEnforced
Project	aws-lab
plan exit=0
```

Đối chiếu từng dòng: versioning đang bật; mã hoá SSE-S3 (`AES256`); cả bốn công tắc Block Public Access đều bật; ACL bị tắt (`BucketOwnerEnforced`); có tag `Project`; và Terraform không thấy lệch (`plan exit=0`).

##### 8.2. Hỏi AWS

`head-bucket` cho biết bucket có tồn tại, bạn có quyền với nó, và nó ở region nào. `get-bucket-policy-status` cho biết bucket có bị công khai qua bucket policy hay không:

```bash
aws s3api head-bucket --bucket $B
aws s3api get-bucket-policy-status --bucket $B
```

```
{
    "BucketArn": "arn:aws:s3:::todo-files-111122223333-ap-southeast-1-an",
    "BucketRegion": "ap-southeast-1",
    "AccessPointAlias": false
}

aws: [ERROR]: An error occurred (NoSuchBucketPolicy) when calling the GetBucketPolicyStatus operation: The bucket policy does not exist
```

Bucket ở đúng region Singapore. Lỗi `NoSuchBucketPolicy` ở đây là tin tốt: bucket chưa có bucket policy nào, nên không có đường nào khiến nó bị công khai. Bài 24 sẽ viết bucket policy và dùng lại lệnh này để xem `IsPublic`.

##### 8.3. Thử thật

Thử đọc object qua Object URL bằng `curl`, như một người lạ trên internet không có quyền gì:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://$B.s3.ap-southeast-1.amazonaws.com/attachments/todo-1/hoa-don.txt
curl -s https://$B.s3.ap-southeast-1.amazonaws.com/attachments/todo-1/hoa-don.txt
```

```
403
<?xml version="1.0" encoding="UTF-8"?>
<Error><Code>AccessDenied</Code><Message>Access Denied</Message><RequestId>4YP411DARESP6MWJ</RequestId><HostId>MIcnlOX/LaoQGN8Swiw1dZfu6K4/KvPxL6zE3PtjELshPz4DsuLFw6qcTTBEZ5Smtr9AksJkusUGhghkTYBvKrOutkIKzJpe</HostId></Error>
```

S3 trả **403 Access Denied**. Đây là kết quả đúng: hoá đơn của người dùng không được để ai cũng tải được. Vậy làm sao để người dùng của todo app xem được file đính kèm của chính họ? Câu trả lời là **presigned URL**, một đường link có chữ ký và hết hạn sau một thời gian, sẽ được làm ở Bài 24.

#### Dọn tài nguyên

Dọn bucket có versioning khó hơn bucket thường, và chính việc dọn này cũng là một bài học.

Bucket Terraform `todo-tf-files-...` (mục 7) được **giữ lại**: Bài 24 và 25 tiếp tục dùng nó. Phần này chỉ dọn bucket `$B` tạo trên console.

Lệnh quen thuộc để xoá bucket cùng mọi thứ bên trong là `aws s3 rb --force`. Thử với bucket đã bật versioning:

```bash
aws s3 rb s3://$B --force
aws s3api list-object-versions --bucket $B \
  --query "{Versions:length(Versions || \`[]\`),DeleteMarkers:length(DeleteMarkers || \`[]\`)}"
```

```
delete: s3://todo-files-111122223333-ap-southeast-1-an/notes.txt
delete: s3://todo-files-111122223333-ap-southeast-1-an/attachments/todo-2/anh-chup.jpg
delete: s3://todo-files-111122223333-ap-southeast-1-an/classes/GLACIER_IR.txt
...
delete: s3://todo-files-111122223333-ap-southeast-1-an/classes/STANDARD_IA.txt
remove_bucket failed: s3://todo-files-111122223333-ap-southeast-1-an An error occurred (BucketNotEmpty) when calling the DeleteBucket operation: The bucket you tried to delete is not empty. You must delete all versions in the bucket.
{
    "Versions": 10,
    "DeleteMarkers": 9
}
```

`--force` xoá từng object bằng lệnh xoá thường, và như mục 6.2 đã cho thấy, với bucket có versioning thì đó chỉ là thêm delete marker. Bucket vẫn còn 10 phiên bản (9 object cộng phiên bản cũ của `notes.txt`) và 9 delete marker, nên S3 từ chối xoá bucket với lỗi `BucketNotEmpty`.

Muốn xoá thật, phải xoá **từng phiên bản và từng delete marker** theo version ID. Lệnh `list-object-versions` với một câu `--query` gom cả hai danh sách thành đúng định dạng mà `delete-objects` cần (tối đa 1.000 mục mỗi lần):

```bash
aws s3api list-object-versions --bucket $B --output json \
  --query "{Objects: [Versions[].{Key:Key,VersionId:VersionId}, DeleteMarkers[].{Key:Key,VersionId:VersionId}][], Quiet: \`true\`}" \
  > all-versions.json
aws s3api delete-objects --bucket $B --delete file://all-versions.json
aws s3api list-object-versions --bucket $B \
  --query "{Versions:length(Versions || \`[]\`),DeleteMarkers:length(DeleteMarkers || \`[]\`)}"
aws s3api delete-bucket --bucket $B
```

```
{
    "Versions": 0,
    "DeleteMarkers": 0
}
```

Bucket giờ trống hẳn và `delete-bucket` thành công. Với bucket có hàng triệu object, cách nhanh và rẻ hơn là đặt một lifecycle rule xoá mọi phiên bản (Bài 25), chờ một hai ngày rồi mới xoá bucket. Trên console, nút **Empty** của bucket cũng xoá hết mọi phiên bản.

Có một khoản phí nhỏ cần biết: các object ở Standard-IA, One Zone-IA, Glacier và Deep Archive vừa bị xoá sau vài giờ, nên S3 vẫn tính đủ thời gian lưu tối thiểu (30, 90, 180 ngày) và kích thước tối thiểu 128 KB của chúng. Với vài file trong lab, tổng cộng chưa tới 0,01 USD. Bản sao tạm của yêu cầu restore cũng biến mất cùng object.

#### Tóm tắt

- **S3** là kho object đọc ghi qua API HTTPS, không phải ổ đĩa: không sửa một phần file được, nhưng không bao giờ đầy, bền dữ liệu "11 số 9", và mọi máy đều dùng chung được. Hợp với file người dùng tải lên, ảnh, backup, log.
- Dữ liệu nằm trong **bucket** (thuộc một region), mỗi **object** có **key**, nội dung (tối đa 5 TB) và metadata. S3 **không có thư mục**: "thư mục" là các key có chung **prefix**, được dựng ra nhờ tham số `delimiter`.
- Tên bucket trong **global namespace** phải không trùng với ai trên thế giới. **Account regional namespace** (mới) bắt buộc tên có đuôi `-<account ID>-<region>-an`, nên không ai chiếm được tên của bạn.
- **ETag** của object tải lên một lần chính là MD5 của nội dung. Object mới tự được mã hoá SSE-S3, và bucket mới mặc định chặn công khai, tắt ACL.
- **Storage class**: Standard → Intelligent-Tiering → Standard-IA / One Zone-IA → Glacier Instant Retrieval → Glacier Flexible Retrieval → Deep Archive: lưu rẻ dần, lấy ra đắt hơn hay chậm hơn. IA tính tối thiểu 30 ngày, Glacier 90 ngày, Deep Archive 180 ngày. Glacier Flexible Retrieval và Deep Archive phải **restore** trước khi đọc (`InvalidObjectState`).
- **Versioning** giữ mọi phiên bản. Xoá thường chỉ thêm **delete marker** và lấy lại được bằng cách xoá marker; xoá theo version ID thì mất vĩnh viễn. Đã bật thì chỉ Suspend được, không tắt hẳn. Mọi phiên bản đều tính tiền lưu trữ.
- Terraform: `aws_s3_bucket` (có `bucket_namespace`), cùng các resource cấu hình riêng như `aws_s3_bucket_versioning`; `force_destroy` chỉ nên bật cho lab.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Lưu file người dùng tải lên, nhiều máy EC2 cùng đọc ghi, không giới hạn dung lượng" | **S3** (không phải EBS) |
| "Nhiều máy cần mount chung một hệ thống file POSIX" | **EFS** (không phải S3) |
| "Dữ liệu đọc thường xuyên" | **S3 Standard** |
| "Không biết trước tần suất truy cập, muốn tự tối ưu chi phí" | **S3 Intelligent-Tiering** |
| "Ít truy cập nhưng khi cần phải lấy ngay (mili giây)" | **Standard-IA**; đọc khoảng mỗi quý thì **Glacier Instant Retrieval** |
| "Dữ liệu tạo lại được, ít truy cập, muốn rẻ nhất mà vẫn lấy ngay" | **One Zone-IA** |
| "Lưu trữ, chấp nhận chờ vài phút tới vài giờ" | **Glacier Flexible Retrieval** (Expedited 1–5 phút) |
| "Lưu theo luật 7–10 năm, rẻ nhất, chấp nhận chờ 12–48 giờ" | **Glacier Deep Archive** |
| "Chống xoá hay ghi đè nhầm" | Bật **Versioning** (thêm **MFA Delete** để chặn xoá vĩnh viễn) |
| "Xoá object trong bucket có versioning rồi muốn lấy lại" | Xoá **delete marker** |
| "Object lớn hơn 5 GB" | Bắt buộc **multipart upload** (khuyên dùng từ 100 MB); một object tối đa 5 TB |
| "Đọc ngay sau khi ghi có thấy dữ liệu mới không?" | Có, S3 **strong read-after-write consistency** |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng chạy trên nhiều máy EC2 trong Auto Scaling Group cho phép người dùng tải ảnh lên. Ảnh phải xem được từ mọi máy và không được mất khi một máy bị thay. Nên lưu ảnh ở đâu?

- A. Ổ EBS gắn vào mỗi máy.
- B. Instance store của mỗi máy.
- C. Một bucket S3.
- D. Ổ EBS gắn vào máy đầu tiên, các máy khác đọc qua mạng.

<details markdown="1">
<summary>Đáp án</summary>

**C.** S3 nằm ngoài các máy, mọi máy đều đọc ghi được, và dữ liệu không phụ thuộc vào vòng đời của máy. A và B gắn với từng máy, nên máy bị thay là mất dữ liệu và máy khác không thấy. D tạo ra một điểm hỏng duy nhất, và EBS thường chỉ gắn được vào một máy.
</details>

**Câu 2.** Một công ty lưu file log, cần giữ 7 năm theo luật. Log gần như không bao giờ được đọc lại; nếu cần thì chấp nhận chờ tới 2 ngày. Chọn storage class nào để chi phí thấp nhất?

- A. S3 Standard-IA.
- B. S3 Glacier Instant Retrieval.
- C. S3 Glacier Flexible Retrieval.
- D. S3 Glacier Deep Archive.

<details markdown="1">
<summary>Đáp án</summary>

**D.** Deep Archive có giá lưu rẻ nhất, và thời gian lấy dữ liệu (Standard tới 12 giờ, Bulk tới 48 giờ) nằm trong mức chấp nhận được. A và B cho lấy ngay nên đắt hơn không cần thiết. C rẻ nhưng vẫn đắt hơn Deep Archive.
</details>

**Câu 3.** Một nhân viên lỡ xoá một file quan trọng trong bucket đã bật versioning, bằng nút Delete thông thường trên console. Cách nhanh nhất để lấy lại file là gì?

- A. Không lấy lại được, vì S3 không có thùng rác.
- B. Xoá delete marker của object đó.
- C. Gửi yêu cầu restore-object.
- D. Tắt versioning của bucket.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Xoá thông thường trong bucket có versioning chỉ thêm delete marker. Xoá marker đi thì phiên bản trước đó lại thành phiên bản hiện tại (lab mục 6.3). A đúng với bucket không bật versioning. C dành cho object ở Glacier. D không lấy lại được file, và versioning cũng không tắt hẳn được.
</details>

**Câu 4.** Đội phát triển lưu hàng triệu ảnh thumbnail, mỗi ảnh khoảng 20 KB, ít khi được xem. Họ chuyển toàn bộ sang S3 Standard-IA để tiết kiệm, nhưng hoá đơn lại tăng. Nguyên nhân có khả năng nhất là gì?

- A. Standard-IA đắt hơn Standard cho mọi object.
- B. Standard-IA tính mỗi object tối thiểu 128 KB, nên object 20 KB bị tính như 128 KB.
- C. Standard-IA lưu ở một AZ nên phải trả thêm phí sao chép.
- D. Standard-IA không hỗ trợ ảnh.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Các class IA tính kích thước tối thiểu 128 KB cho mỗi object, nên với object rất nhỏ, tiền lưu ở IA có thể cao hơn ở Standard. Thêm vào đó là phí lấy dữ liệu mỗi lần ảnh được xem. C sai vì Standard-IA lưu ở ít nhất 3 AZ (One Zone-IA mới là một AZ). A và D sai.
</details>

**Câu 5.** Một bucket đã bật versioning. Quản trị viên muốn tắt versioning vì chi phí lưu trữ tăng. Phát biểu nào đúng?

- A. Đặt trạng thái Disabled, mọi phiên bản cũ tự bị xoá.
- B. Chỉ có thể đặt Suspended; các phiên bản cũ vẫn còn và vẫn tính tiền cho tới khi bị xoá, ví dụ bằng lifecycle rule.
- C. Phải xoá rồi tạo lại bucket mới tắt được versioning.
- D. Suspended sẽ xoá các delete marker.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Versioning đã bật thì chỉ có thể chuyển sang Suspended (lab mục 6.4: `Disabled` bị từ chối). Suspended không xoá phiên bản nào, nên muốn giảm chi phí phải xoá các phiên bản cũ, thường bằng lifecycle rule (Bài 25). C có thể làm được nhưng không cần thiết, và là cách rất tốn công.
</details>

Bucket hiện tại an toàn nhưng chỉ có bạn dùng được. Bài sau, S3 phần 2, đi vào bảo mật: bucket policy, Block Public Access, các kiểu mã hoá, và **presigned URL** để người dùng của todo app tải file lên và xem file của họ mà không cần quyền AWS nào. Ta cũng sẽ thêm API tải file đính kèm vào todo app.
