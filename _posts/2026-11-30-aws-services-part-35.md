---
layout: post
title:  "258. AWS service cơ bản (Bài 35: SNS – phát thông báo tới nhiều nơi)."
date:   2026-11-30 08:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SNS]
image: assets/images/post_258/aws-sns.png
series: aws-services
---
[Bài trước](/aws-services-part-34/) là SES gửi email. Bài này là **SNS**, dịch vụ phát thông điệp mà SES, CloudWatch và nhiều service khác dùng để báo tin.

#### Là gì và giải quyết vấn đề gì
Giả sử một sự kiện xảy ra (đơn hàng mới, alarm bị kích hoạt) và có ba nơi cần biết: gửi email cho đội vận hành, đẩy vào hàng đợi cho worker, gọi một webhook. Nếu code gọi tay từng nơi, thêm nơi thứ tư là phải sửa code. <mark>SNS</mark> (Simple Notification Service) giải bằng mô hình **publish/subscribe**: nơi phát chỉ gửi một thông điệp vào một **topic**, và mọi **subscriber** đăng ký topic đó đều nhận được bản sao.

Nếu bạn quen RabbitMQ thì SNS giống một exchange kiểu fanout, còn Redis pub/sub thì giống về ý tưởng nhưng SNS là dịch vụ có bền vững và có retry.

#### Khái niệm cần nhớ
- **Topic**: kênh để phát thông điệp. Có loại <mark>Standard</mark> (không đảm bảo thứ tự, thông lượng rất cao) và <mark>FIFO</mark> (đảm bảo thứ tự và chống trùng, giới hạn hơn).
- **Publisher**: ai gửi vào topic, có thể là code của bạn hoặc service AWS như CloudWatch Alarm, S3.
- **Subscription**: đăng ký nhận từ topic, qua các **protocol** như <mark>SQS</mark>, <mark>Lambda</mark>, <mark>HTTP/HTTPS</mark>, email, SMS, thiết bị di động.
- **Filter policy**: subscriber chỉ nhận thông điệp có thuộc tính khớp, nên một topic phục vụ nhiều mục đích mà mỗi bên vẫn chỉ thấy phần của mình.
- **Fanout**: mẫu kinh điển, một topic phát sang nhiều hàng đợi SQS để nhiều hệ thống xử lý song song, độc lập.

#### Khi nào dùng, khi nào không
| Nhu cầu | Dùng gì |
|---|---|
| Một sự kiện, nhiều bên cần nhận | SNS |
| Việc cần xếp hàng cho đúng một worker xử lý | SQS |
| Báo alarm tới email, chat | SNS |
| Luật định tuyến phức tạp theo nội dung, nguồn bên thứ ba | EventBridge phù hợp hơn |
| Cần replay thông điệp cũ | SNS không lưu để đọc lại, hãy cân nhắc Kinesis hoặc FIFO với kho lưu |

SNS **đẩy** thông điệp ngay, không giữ lại chờ ai đó đến lấy. Vì vậy muốn bền vững thì cho SQS làm subscriber.

#### Chi phí
Tính theo **số lần publish** và **số lượt gửi tới subscriber**, mức giá khác nhau tuỳ protocol: gửi tới SQS hoặc Lambda rất rẻ, còn SMS và gọi thoại đắt hơn nhiều và khác nhau theo quốc gia. Có một lượng miễn phí hàng tháng. Dữ liệu truyền ra ngoài AWS tính phí như thông thường.

#### Lưu ý khi làm thật
- Subscriber email phải **bấm xác nhận** trong thư mới nhận được, hay bị quên khi thử.
- Khi subscribe SQS vào SNS, phải cấp quyền trong **access policy** của hàng đợi cho topic được gửi vào, không là mất tin mà không có lỗi rõ ràng.
- Bật **dead-letter queue** cho subscription để giữ lại tin gửi thất bại.
- Thông điệp có giới hạn kích thước; dữ liệu lớn thì để trong S3 và chỉ gửi tham chiếu.
- Cho phép **giao ít nhất một lần**, nên phía nhận phải chịu được tin trùng.
- Topic và subscriber khác Region hoặc khác tài khoản vẫn làm được nhưng cần cấu hình quyền cẩn thận.
- Gửi SMS cần xin hạn mức và có quy định riêng theo từng nước.

#### Tóm tắt
- <mark>SNS</mark> là pub/sub: một thông điệp, nhiều người nhận.
- Kết hợp SNS với SQS để vừa fanout vừa bền vững.
- Nhớ cấp quyền, xác nhận subscription và thiết kế phía nhận chịu được tin trùng.

Bài tiếp theo: [SQS](/aws-services-part-36/)
