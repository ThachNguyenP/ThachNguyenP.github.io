---
layout: post
title:  "259. AWS service cơ bản (Bài 36: SQS – hàng đợi thông điệp không cần quản server)."
date:   2026-11-30 08:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SQS]
image: assets/images/post_259/aws-sqs.png
series: aws-services
---
[Bài trước](/aws-services-part-35/) là SNS phát thông điệp đi nhiều nơi. Bài này là bạn đồng hành của nó: **SQS**, nơi thông điệp xếp hàng chờ được xử lý.

#### Là gì và giải quyết vấn đề gì
Khi web nhận một việc nặng (gửi mail, xử lý ảnh, gọi API chậm), làm ngay trong request sẽ khiến người dùng chờ và dễ quá tải. Cách quen thuộc là ghi việc vào hàng đợi, trả lời người dùng ngay, rồi để worker xử lý sau. Trên VPS bạn sẽ cài RabbitMQ hay dùng Sidekiq với Redis. <mark>SQS</mark> (Simple Queue Service) là hàng đợi do AWS vận hành: không cài, không vá, không lo đầy đĩa, không giới hạn số thông điệp chờ.

Nó **tách** phía gửi khỏi phía nhận: hai bên không cần chạy cùng lúc, không cần cùng tốc độ.

#### Khái niệm cần nhớ
- **Standard và FIFO**: <mark>Standard</mark> thông lượng gần như không giới hạn, thứ tự không đảm bảo, có thể giao trùng. <mark>FIFO</mark> đảm bảo thứ tự và chống trùng, đổi lại thông lượng bị giới hạn.
- **Visibility timeout**: khi worker nhận thông điệp, nó bị ẩn tạm; xử lý xong phải **xoá**, nếu không hết thời gian ẩn nó hiện lại cho worker khác. Đây là cơ chế retry.
- **Long polling**: worker chờ tới 20 giây cho tới khi có thông điệp, ít request vô ích hơn, rẻ hơn.
- **Dead-letter queue (DLQ)**: thông điệp bị nhận quá số lần cho phép (<mark>maxReceiveCount</mark>) sẽ chuyển sang hàng đợi riêng để bạn điều tra.
- **Retention**: thông điệp được giữ trong hàng đợi một khoảng thời gian cấu hình được, quá hạn sẽ bị xoá.

So với những lựa chọn quen thuộc:

| | Sidekiq/Redis | RabbitMQ | SQS |
|---|---|---|---|
| Hạ tầng | Tự chạy Redis | Tự chạy broker | AWS lo hết |
| Mô hình | Pull | Push | Pull |
| Giao thức | Redis | AMQP | HTTPS API |
| Routing phức tạp | Hạn chế | Mạnh | Đơn giản, ghép với SNS |

#### Khi nào dùng, khi nào không
Dùng SQS khi cần **đệm tải**, **tách các thành phần**, hoặc xử lý nền có retry. Hợp với Lambda và ECS worker (Lambda còn có thể tự lấy thông điệp từ SQS làm trigger).

Không nên dùng khi cần routing theo nội dung phức tạp, cần nhiều consumer cùng đọc một thông điệp (hãy cho SNS phát vào nhiều queue), hoặc cần đọc lại luồng sự kiện cũ (SQS xoá sau khi xử lý).

#### Chi phí
Tính theo **số request** (gửi, nhận, xoá đều là request) và dữ liệu truyền ra ngoài. Mỗi tháng có một lượng request miễn phí, sau đó mức giá trên mỗi triệu request rất thấp, FIFO đắt hơn Standard một chút. Dùng long polling và gom nhiều thông điệp trong một lần gọi (batch) là cách giảm hoá đơn.

#### Lưu ý khi làm thật
- Thiết kế worker **idempotent**, vì thông điệp có thể giao hơn một lần.
- Đặt visibility timeout **lớn hơn** thời gian xử lý dài nhất, không thì một việc bị làm hai lần song song.
- **Luôn tạo DLQ** và đặt cảnh báo khi DLQ có tin, nếu không việc hỏng sẽ lặp mãi và chặn hàng đợi.
- Kích thước một thông điệp có giới hạn; dữ liệu lớn để trong S3, chỉ gửi tham chiếu.
- Đừng quên xoá thông điệp sau khi xử lý thành công.
- Mã hoá hàng đợi và giới hạn quyền gửi/nhận bằng access policy và IAM.

#### Tóm tắt
- <mark>SQS</mark> là hàng đợi được quản lý, tách phía gửi và phía nhận.
- Nhớ visibility timeout, long polling và DLQ; worker phải idempotent.
- Ghép với SNS để fanout, với Lambda hoặc ECS để xử lý nền.

Bài tiếp theo: [SSM Parameter Store](/aws-services-part-37/)
