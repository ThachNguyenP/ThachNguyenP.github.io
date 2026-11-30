---
layout: post
title:  "232. AWS service cơ bản (Bài 9: CloudWatch Integration – từ log ra metric, alarm và đích khác)."
date:   2026-11-30 04:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudWatch]
image: assets/images/post_232/aws-cloudwatch-integration.png
series: aws-services
---
[Bài trước](/aws-services-part-8/) nói về EventBridge. Bài này gom các mảnh của CloudWatch lại: log của ứng dụng không chỉ để đọc, mà còn **biến thành số liệu, cảnh báo, và chuyển đi nơi khác** để xử lý.

#### Là gì và giải quyết vấn đề gì
Trên VPS tôi hay chạy <mark>grep ERROR</mark> trên file log rồi đếm bằng tay, hoặc dựng cả ELK để tìm kiếm. Với **CloudWatch Logs** thì log đã nằm sẵn ở đó (bài sau nói về Log Group), và bạn có ba cách "tích hợp" để dùng chúng tiếp: **metric filter** biến dòng log thành metric, **alarm** cảnh báo trên metric đó, và **subscription filter** truyền log theo thời gian thực sang nơi khác.

#### Khái niệm cần nhớ
- **Metric filter**: một mẫu tìm kiếm gắn vào log group. Mỗi dòng khớp (như chứa chữ <mark>ERROR</mark> hoặc trường <mark>status = 500</mark>) làm tăng một **custom metric**. Chỉ tính cho log **đến sau khi** tạo filter, không quét ngược log cũ.
- **Alarm trên metric**: từ metric vừa tạo, đặt cảnh báo "hơn 10 lỗi trong 5 phút thì báo". Đây là cách biến log thành cảnh báo mà không cần sửa code.
- **Subscription filter**: đẩy các dòng log khớp mẫu theo **thời gian thực** tới **Lambda**, **Kinesis Data Firehose** hoặc **Kinesis Data Streams**. Từ Firehose có thể ghi tiếp vào S3 hoặc OpenSearch.
- **Gửi vào OpenSearch**: console có luồng dựng sẵn, bản chất là một subscription filter kèm Lambda đẩy log vào cụm OpenSearch để tìm kiếm và dashboard.
- **Logs Insights**: ngôn ngữ truy vấn trực tiếp trên log, dùng cho điều tra tức thời, không phải tích hợp liên tục.

#### Khi nào dùng, khi nào không
| Mục tiêu | Cách |
|---|---|
| Báo khi số lỗi trong log tăng | Metric filter + Alarm |
| Xử lý mỗi dòng log bằng code riêng | Subscription filter tới Lambda |
| Lưu log lâu dài rẻ, phân tích sau | Subscription tới Firehose rồi S3 |
| Tìm kiếm full-text, dashboard phong phú | Đưa sang OpenSearch |
| Điều tra một lần | Logs Insights |

Nếu ứng dụng đã phát **metric trực tiếp**, đừng đi vòng qua log. Metric filter hợp khi bạn không sửa được code hoặc chỉ có log.

#### Chi phí
Metric filter tạo **custom metric** nên tính phí theo metric. Subscription filter bản thân không đắt, nhưng bạn trả tiền cho **đích** (Lambda, Firehose, OpenSearch) và dữ liệu truyền đi. Log nhiều thì hoá đơn lớn lên ở cả ghi log, đích nhận lẫn lưu trữ.

#### Lưu ý khi làm thật
- **Chặn vòng lặp**: Lambda xử lý log mà tự ghi log vào chính log group đang theo dõi sẽ tạo vòng lặp vô tận.
- Mỗi log group có giới hạn số subscription filter, không phải muốn bao nhiêu cũng được.
- Mẫu filter phân biệt chữ hoa thường; thử mẫu bằng công cụ test trong console trước khi dùng.
- Metric filter **không có giá trị khi không có log khớp**; trong alarm nên đặt cách xử lý dữ liệu thiếu là "không vi phạm".
- Log dạng JSON cho phép lọc theo trường, dễ hơn nhiều so với dòng văn bản tự do.

#### Tóm tắt
- Từ log có thể tạo metric (metric filter) rồi đặt alarm, mà không đổi code.
- Subscription filter đẩy log thời gian thực sang Lambda, Firehose hoặc Kinesis, rồi tiếp tới S3 hay OpenSearch.
- Cẩn thận vòng lặp log, giới hạn filter và chi phí ở phía đích.

Bài tiếp theo: [CloudWatch Log Group – nơi chứa log](/aws-services-part-10/)
