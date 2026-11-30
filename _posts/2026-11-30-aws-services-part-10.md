---
layout: post
title:  "233. AWS service cơ bản (Bài 10: CloudWatch Log Group – nơi chứa log)."
date:   2026-11-30 04:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudWatch]
image: assets/images/post_233/aws-cloudwatch-log-group.png
series: aws-services
---
[Bài trước](/aws-services-part-9/) nói cách dùng log để tạo metric và đẩy đi nơi khác. Bài này quay về gốc: log nằm ở đâu và quản lý ra sao, tức **CloudWatch Log Group**.

#### Là gì và giải quyết vấn đề gì
Trên VPS, log ứng dụng là file trong <mark>/var/log</mark>, cần logrotate, hết đĩa thì chết, và máy mất thì log mất theo. Container và Lambda còn khó hơn vì chúng biến mất ngay sau khi chạy. **CloudWatch Logs** gom log về một nơi tập trung, bền vững, có tìm kiếm; **log group** là đơn vị tổ chức bạn làm việc hằng ngày.

#### Khái niệm cần nhớ
- **Log group**: nhóm log của cùng một ứng dụng hay thành phần. Cấu hình **retention**, mã hoá, quyền truy cập đều đặt ở cấp này. Tên thường theo quy ước như <mark>/ecs/tên-app</mark> hay <mark>/aws/lambda/tên-hàm</mark>.
- **Log stream**: chuỗi các dòng log từ một nguồn cụ thể trong group, như một container hoặc một lần chạy Lambda.
- **Retention**: thời gian giữ log. **Mặc định là không bao giờ hết hạn**, nghĩa là log tích luỹ và tính tiền mãi.
- **Log class**: loại **Standard** đầy đủ tính năng, loại **Infrequent Access** rẻ hơn cho log ít khi đọc nhưng hạn chế một số tính năng.
- **Mã hoá**: mặc định có mã hoá phía AWS; muốn tự quản khoá có thể gắn **KMS key** cho group.

#### Khi nào dùng, khi nào không
| Nhu cầu | Gợi ý |
|---|---|
| Log của Lambda, ECS, EC2 (qua agent), RDS | CloudWatch Logs là nơi tự nhiên nhất |
| Lưu trữ lâu năm, hiếm khi đọc | Xuất hoặc đẩy sang S3, rẻ hơn |
| Tìm kiếm full-text nặng, phân tích phức tạp | Đưa sang OpenSearch |

Với dự án nhỏ, cứ để log vào log group và đặt retention là đủ.

#### Chi phí
Tính chủ yếu theo **lượng log ghi vào** (ingestion) và **dung lượng lưu trữ** theo tháng, thêm phí cho truy vấn Logs Insights theo lượng dữ liệu quét. Ingestion thường là khoản lớn nhất, nên log quá chi tiết (mức debug ở production) rất tốn.

#### Lưu ý khi làm thật
- **Đặt retention ngay** khi tạo, ví dụ 14 hay 30 ngày tuỳ nhu cầu. Đây là bẫy phổ biến nhất khiến hoá đơn tăng âm thầm.
- Log group do service tự tạo (như Lambda) thường để retention vô hạn, nhớ vào chỉnh.
- **Đừng ghi dữ liệu nhạy cảm** (mật khẩu, token, số thẻ) vào log; ai có quyền đọc log đều thấy.
- Log dạng JSON có cấu trúc giúp tìm kiếm và lọc dễ hơn hẳn văn bản tự do.
- Cấp quyền đọc log theo từng group qua IAM, không cấp rộng cho mọi người.
- Xoá log group nghĩa là mất toàn bộ log trong đó; không có thùng rác.

#### Tóm tắt
- Log group là nơi gom log tập trung, mỗi group chứa nhiều log stream.
- Retention mặc định là vô hạn, hãy đặt ngay để tránh tốn tiền.
- Chi phí chính ở lượng log ghi vào; không ghi dữ liệu nhạy cảm.

Bài tiếp theo: [CodeBuild – build và test trên cloud](/aws-services-part-11/)
