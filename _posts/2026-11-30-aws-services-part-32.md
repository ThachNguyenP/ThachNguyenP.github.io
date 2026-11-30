---
layout: post
title:  "255. AWS service cơ bản (Bài 32: S3 – kho lưu trữ đối tượng gần như vô hạn)."
date:   2026-11-30 08:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, S3]
image: assets/images/post_255/aws-s3.png
series: aws-services
---
[Bài trước](/aws-services-part-31/) nói về Route 53. Bài này đến với service lâu đời và phổ biến bậc nhất của AWS: **S3**.

#### Là gì và giải quyết vấn đề gì
Trên VPS, file upload của người dùng nằm ngay trong ổ đĩa. Khi đĩa đầy bạn phải mở rộng, khi có nhiều server thì file nằm ở máy nào cũng rối, và backup phải tự lo. <mark>S3</mark> (Simple Storage Service) là kho **object storage**: bạn ném file (gọi là **object**) vào một **bucket**, lấy lại qua HTTPS. Không có ổ đĩa để đầy, không có máy để vá, độ bền dữ liệu cực cao vì AWS tự nhân bản qua nhiều AZ.

S3 không phải ổ đĩa. Nó không có thư mục thật, không sửa một đoạn giữa file; bạn thay cả object. Đổi lại nó gần như không giới hạn dung lượng.

#### Khái niệm cần nhớ
- **Bucket**: container chứa object. Tên bucket phải **duy nhất toàn cầu**, và bucket gắn với một Region.
- **Object và key**: object gồm dữ liệu cộng metadata; <mark>key</mark> là "đường dẫn" dạng chuỗi, dấu gạch chéo chỉ là quy ước hiển thị.
- **Storage class**: <mark>Standard</mark> cho dữ liệu truy cập thường xuyên, <mark>Infrequent Access</mark> cho dữ liệu ít đụng tới, các lớp <mark>Glacier</mark> cho lưu trữ lâu dài, truy xuất chậm hơn, và <mark>Intelligent-Tiering</mark> tự chuyển lớp.
- **Versioning**: giữ nhiều phiên bản của một object, cứu bạn khi lỡ ghi đè hoặc xoá.
- **Lifecycle rule**: tự động chuyển lớp hoặc xoá object sau một số ngày.
- **Presigned URL**: link tạm thời cho phép tải lên hoặc tải xuống mà không cần để lộ credential.

#### Khi nào dùng, khi nào không
| Dùng S3 cho | Không nên dùng S3 cho |
|---|---|
| Ảnh, video, file người dùng upload | Cơ sở dữ liệu giao dịch |
| Backup, log, file export | Ổ đĩa cho hệ điều hành hay ứng dụng cần ghi nhỏ liên tục |
| Web tĩnh (kết hợp CloudFront) | Hệ thống cần khoá file kiểu ổ đĩa mạng |
| Data lake, file đầu vào cho batch | Dữ liệu cần truy vấn từng bản ghi nhanh |

#### Chi phí
Tính theo ba thứ chính: **dung lượng lưu theo GB mỗi tháng** (tuỳ storage class), **số request** (PUT, GET... mỗi loại một mức), và **dữ liệu truyền ra internet**. Truyền vào S3 thường miễn phí. Lớp lưu trữ lạnh rẻ khi lưu nhưng có phí truy xuất và thời gian lưu tối thiểu, nên chọn sai có thể đắt hơn Standard. Phiên bản cũ khi bật versioning cũng tính dung lượng.

#### Lưu ý khi làm thật
- Giữ bật **Block Public Access**. Phần lớn sự cố lộ dữ liệu trên mạng là bucket để public nhầm. Muốn phục vụ file công khai, hãy đặt CloudFront phía trước thay vì mở bucket.
- Phân quyền bằng **IAM role** và <mark>bucket policy</mark>, không nhúng access key vào code.
- Bật **mã hoá** (mặc định hiện đã bật mã hoá phía server) và cân nhắc dùng KMS nếu cần kiểm soát khoá.
- Đặt lifecycle rule xoá phiên bản cũ và các lần upload dở (<mark>multipart</mark>), nếu không chúng âm thầm tốn tiền.
- Bucket có thể gửi sự kiện tới Lambda, SQS, SNS khi có object mới, rất tiện cho xử lý ảnh.

#### Tóm tắt
- <mark>S3</mark> là kho object bền vững, không giới hạn, truy cập qua HTTPS.
- Chọn storage class theo tần suất truy cập, bật versioning và lifecycle.
- Luôn chặn truy cập công khai và phân quyền bằng IAM.

Bài tiếp theo: [Security Group](/aws-services-part-33/)
