---
layout: post
title:  "249. AWS service cơ bản (Bài 26: Lambda – chạy code không cần server)."
date:   2026-11-30 07:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Lambda]
image: assets/images/post_249/aws-lambda.png
series: aws-services
---
[Bài trước](/aws-services-part-25/) là mã hóa. Giờ đến một cách chạy code hoàn toàn khác với container hay máy chủ: <mark>Lambda</mark>.

#### Là gì và giải quyết vấn đề gì
Tôi từng thuê cả một VPS chỉ để chạy một đoạn script mỗi đêm, hoặc để xử lý ảnh khi người dùng tải lên. Máy bật 24/7 nhưng việc chỉ chạy vài giây. <mark>Lambda</mark> là dịch vụ chạy **hàm** theo sự kiện: bạn tải code lên, chọn thứ gì sẽ kích hoạt nó, AWS lo toàn bộ phần máy chủ. Hàm chạy khi có sự kiện, xong thì dừng, và bạn chỉ trả tiền cho thời gian nó thực sự chạy. Không có sự kiện thì không tốn đồng nào.

#### Khái niệm cần nhớ
- <mark>Function</mark>: đơn vị code bạn triển khai, có runtime (ngôn ngữ), bộ nhớ và thời gian chạy tối đa.
- <mark>Trigger</mark> (nguồn sự kiện): thứ gọi hàm, như API Gateway, S3 khi có file mới, SQS, EventBridge theo lịch, SNS.
- <mark>Execution role</mark>: IAM role cho hàm, quyết định hàm được gọi dịch vụ nào khác.
- <mark>Cold start</mark>: lần chạy đầu sau một thời gian không dùng cần khởi tạo môi trường nên chậm hơn; các lần sau nhanh hơn.
- <mark>Concurrency</mark>: số bản của hàm chạy song song. Lambda tự nhân bản theo tải, và bạn có thể đặt trần để bảo vệ hệ thống phía sau.

Đổi lại sự tiện lợi, Lambda có giới hạn: thời gian chạy tối đa cho mỗi lần gọi là có hạn, không giữ trạng thái giữa các lần gọi, và dung lượng code, bộ nhớ có trần. Không phù hợp cho tiến trình chạy dài.

| | Lambda | ECS Fargate |
|---|---|---|
| Mô hình | Hàm theo sự kiện | Container chạy liên tục |
| Tính tiền | Theo lượt gọi và thời gian chạy | Theo thời gian task chạy |
| Chạy dài, giữ kết nối | Không hợp | Hợp |
| Tải thưa thớt | Rất hợp | Tốn vì chạy không |

#### Khi nào dùng, khi nào không
**Dùng** cho việc ngắn, rời rạc, theo sự kiện: xử lý file vừa upload, cron nhỏ, webhook, xử lý message từ SQS, nối các dịch vụ AWS với nhau, API ít tải.

**Không nên** cho tiến trình chạy lâu, ứng dụng cần giữ kết nối liên tục (WebSocket tự quản), tải cao và đều đặn (container thường rẻ hơn), hoặc khi độ trễ cực thấp và ổn định là bắt buộc.

#### Chi phí
Mô hình tính tiền: theo **số lượt gọi** và theo **thời gian chạy nhân với bộ nhớ cấp**. Có hạn mức miễn phí hàng tháng. Cấp nhiều bộ nhớ hơn thường cũng cấp thêm CPU, nên đôi khi tăng bộ nhớ làm hàm chạy nhanh hơn và tổng chi phí không tăng nhiều. Phí khác phát sinh từ dịch vụ đi kèm như API Gateway, log, traffic ra ngoài.

#### Lưu ý khi làm thật
- Hàm đặt trong VPC để vào database riêng vẫn dùng được, nhưng cần cấu hình subnet và security group đúng, và cần đường ra internet nếu gọi dịch vụ ngoài.
- Đặt giới hạn concurrency khi hàm gọi vào database; Lambda nhân bản rất nhanh và có thể làm nghẹt kết nối.
- Hàm có thể bị gọi lặp (retry), nên viết sao cho chạy hai lần cũng không gây hại (idempotent).
- Đừng bỏ qua log: mỗi lần chạy ghi log vào CloudWatch, và log tích tụ cũng tốn tiền; đặt thời gian lưu hợp lý.
- Đặt thời gian chờ (timeout) sát với nhu cầu thật, kẻo hàm treo âm thầm tốn tiền.

#### Tóm tắt
- <mark>Lambda</mark> chạy hàm theo sự kiện, không quản server, trả tiền theo lượt gọi và thời gian chạy.
- Hợp với việc ngắn, thưa, rời rạc; không hợp với tiến trình chạy dài hoặc tải cao đều.
- Chú ý cold start, concurrency và idempotent.

Bài tiếp theo: [OpenSearch](/aws-services-part-27/)
