---
layout: post
title:  "260. AWS service cơ bản (Bài 37: SSM Parameter Store – nơi cất cấu hình và secret)."
date:   2026-11-30 09:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SSM]
image: assets/images/post_260/aws-ssm-parameter.png
series: aws-services
---
[Bài trước](/aws-services-part-36/) là SQS. Bài này nói về chỗ để ứng dụng lấy cấu hình và bí mật mà không phải nhét vào code: **SSM Parameter Store**.

#### Là gì và giải quyết vấn đề gì
Trên VPS, cấu hình thường nằm trong file .env cạnh ứng dụng, được chép bằng tay hoặc qua script. Rủi ro rõ ràng: lỡ commit lên Git, mỗi server một phiên bản khác nhau, đổi mật khẩu phải đi từng máy. <mark>Parameter Store</mark> (thuộc <mark>AWS Systems Manager</mark>) là kho key-value tập trung: bạn lưu giá trị theo tên, ứng dụng đọc lúc khởi động hoặc lúc chạy, quyền đọc kiểm soát bằng IAM.

#### Khái niệm cần nhớ
- **Ba kiểu giá trị**: <mark>String</mark> (chuỗi thường), <mark>StringList</mark> (danh sách phân cách bằng dấu phẩy), <mark>SecureString</mark> (mã hoá bằng KMS, dùng cho mật khẩu, token).
- **Tên theo phân cấp**: đặt tên dạng đường dẫn như /pulse/prod/db-password để gom nhóm và cấp quyền theo tiền tố. Có thể đọc cả một nhánh trong một lần.
- **Tầng Standard và Advanced**: Standard là mặc định, miễn phí lưu trữ, giá trị nhỏ. Advanced cho giá trị lớn hơn, nhiều tham số hơn, có thêm chính sách như hết hạn, nhưng tốn phí.
- **Version**: mỗi lần sửa tạo version mới, xem lại và quay về được.
- **Tích hợp**: ECS, Lambda, CodeBuild, CloudFormation đều có thể tham chiếu tham số trực tiếp, không cần code gọi API.

So sánh với dịch vụ gần giống:

| | Parameter Store | Secrets Manager |
|---|---|---|
| Mục đích chính | Cấu hình và secret đơn giản | Secret cần quản lý nghiêm ngặt |
| Tự động xoay vòng secret | Không có sẵn | Có, tích hợp sẵn với RDS và nhiều loại khác |
| Chi phí | Rất thấp, tầng Standard miễn phí | Tính theo secret mỗi tháng và theo lượt gọi |
| Độ đơn giản | Cao | Nhiều tính năng hơn |

#### Khi nào dùng, khi nào không
Dùng Parameter Store cho URL dịch vụ, cờ tính năng, tên bucket, và các secret không cần tự xoay như API key bên thứ ba. Khi cần **tự xoay mật khẩu database** theo lịch, Secrets Manager hợp hơn. Dữ liệu lớn hoặc thay đổi liên tục không thuộc về đây; hãy dùng S3 hoặc DynamoDB.

#### Chi phí
Tầng Standard **không tính phí lưu trữ** tham số. Tầng Advanced tính theo số tham số mỗi tháng. Lượt gọi API có tính phí ở mức cao thông lượng hoặc ở tầng Advanced; còn thông thường chi phí gần như bằng không. SecureString dùng khoá KMS nên khoá do bạn tự tạo (customer managed) sẽ phát sinh phí KMS, còn khoá do AWS quản lý mặc định thì không.

#### Lưu ý khi làm thật
- Luôn dùng <mark>SecureString</mark> cho thứ nhạy cảm. Tham số String thường hiển thị rõ cho ai có quyền đọc.
- Cấp quyền IAM theo **tiền tố đường dẫn** và nhớ cấp thêm quyền giải mã KMS khi dùng SecureString, thiếu quyền này là lỗi rất hay gặp.
- Có **giới hạn tốc độ gọi API**. Đừng gọi mỗi request; đọc một lần lúc khởi động hoặc cache lại.
- Parameter Store theo **Region**, và tên tham số nhạy cảm chữ hoa chữ thường.
- Đặt tên có quy ước theo môi trường (dev, staging, prod) ngay từ đầu, sửa sau rất phiền.
- Ứng dụng đổi giá trị xong thường cần khởi động lại mới nhận, trừ khi bạn đọc động.

#### Tóm tắt
- <mark>Parameter Store</mark> là kho cấu hình và secret tập trung, kiểm soát bằng IAM, mã hoá bằng KMS.
- Đặt tên phân cấp, dùng SecureString cho thứ nhạy cảm.
- Cần xoay vòng secret tự động thì chuyển sang Secrets Manager.

Bài tiếp theo: [VPC](/aws-services-part-38/)
