---
layout: post
title:  "239. AWS service cơ bản (Bài 16: DynamoDB – NoSQL serverless, độ trễ thấp ở mọi quy mô)."
date:   2026-11-30 05:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, DynamoDB]
image: assets/images/post_239/aws-dynamodb.png
series: aws-services
---
[Bài trước](/aws-services-part-15/) là <mark>DAX</mark>, cache của DynamoDB. Giờ nói về chính **DynamoDB**.

#### Là gì và giải quyết vấn đề gì
<mark>DynamoDB</mark> là cơ sở dữ liệu **NoSQL dạng key-value và document**, do AWS vận hành hoàn toàn. Bạn không có server, không vá lỗi, không chọn phiên bản, không lo đầy đĩa. Dữ liệu được tự nhân bản qua nhiều <mark>Availability Zone</mark> trong một Region, và độ trễ truy cập ở mức vài mili giây dù bảng nhỏ hay rất lớn.

So với Postgres tự dựng trên VPS, DynamoDB đánh đổi: bạn **mất sự linh hoạt của SQL** (join, truy vấn tuỳ ý) nhưng đổi lại có khả năng mở rộng gần như không giới hạn mà không phải tối ưu hay chia shard. Thiết kế đúng là phải biết trước **cách truy vấn dữ liệu**.

#### Khái niệm cần nhớ
- **Table, item, attribute**: bảng chứa các item (như dòng), mỗi item có các attribute. Các item trong cùng bảng không bắt buộc cùng cấu trúc.
- **Primary key**: gồm **partition key**, hoặc cặp partition key và **sort key**. Đây là cách duy nhất để truy cập nhanh. Chọn partition key phân bố đều là chuyện sống còn.
- **Index phụ**: <mark>GSI</mark> (global secondary index) và <mark>LSI</mark> (local secondary index) cho phép truy vấn theo khoá khác.
- **Chế độ dung lượng**: **on-demand** (trả theo số lượt đọc ghi thực tế) hoặc **provisioned** (đăng ký trước năng lực đọc ghi, có thể kèm auto scaling).
- **Tính năng đi kèm**: TTL tự xoá item hết hạn, Streams phát sự kiện thay đổi (hay nối với Lambda), point-in-time recovery để khôi phục, global tables để nhân bản đa Region.

#### Khi nào dùng, khi nào không

| Tiêu chí | DynamoDB | <mark>RDS</mark> / Aurora |
|---|---|---|
| Mô hình truy vấn | Biết trước, theo key | Linh hoạt, SQL, join |
| Mở rộng | Gần như tự động | Có giới hạn, cần thiết kế |
| Quản trị | Gần như không | Còn cấu hình, bảo trì |
| Báo cáo, truy vấn ad hoc | Yếu | Mạnh |
| Giao dịch phức tạp nhiều bảng | Có transaction nhưng hạn chế | Tự nhiên |

Hợp với giỏ hàng, session, hồ sơ người dùng, dữ liệu IoT, leaderboard. Không hợp khi nghiệp vụ cần nhiều quan hệ và báo cáo linh hoạt.

#### Chi phí
Hai cách tính chính: on-demand trả theo **số lượt đọc và ghi**, provisioned trả theo **năng lực đọc ghi đã đăng ký** theo giờ. Ngoài ra tính **dung lượng lưu trữ**, backup, global tables và các tính năng khác. On-demand tiện cho tải khó đoán; provisioned có lợi khi tải ổn định. Đơn giá xem trang giá hiện hành.

#### Lưu ý khi làm thật
- **Chọn partition key kém** (ví dụ ngày hiện tại hoặc một giá trị dùng chung) gây "hot partition", bị giới hạn tốc độ dù tổng năng lực còn dư.
- **Dùng Scan thay Query**: quét cả bảng, chậm và tốn tiền khi bảng lớn.
- **Thiết kế như SQL**: tách nhiều bảng chuẩn hoá rồi cố join ở ứng dụng. Nên thiết kế theo truy vấn, đôi khi gộp dữ liệu vào cùng bảng.
- **Giới hạn kích thước item**: một item có mức tối đa, dữ liệu lớn nên để ở <mark>S3</mark> và lưu tham chiếu. Hãy kiểm tra giới hạn trên tài liệu.
- **Quên bật backup** (PITR) cho dữ liệu quan trọng.
- Index phụ cũng tốn tiền ghi và lưu trữ; đừng tạo thừa.

#### Tóm tắt
- DynamoDB là NoSQL serverless, độ trễ thấp, mở rộng gần như tự động.
- Phải thiết kế theo cách truy vấn và chọn key cẩn thận.
- Chọn on-demand cho tải khó đoán, provisioned cho tải ổn định.
- Không thay thế được CSDL quan hệ khi cần truy vấn linh hoạt.

Bài tiếp theo: [EC2 Auto Scaling](/aws-services-part-17/)
