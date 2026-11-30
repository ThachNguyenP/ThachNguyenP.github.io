---
layout: post
title:  "252. AWS service cơ bản (Bài 29: Aurora – database quan hệ kiểu cloud, tương thích MySQL/PostgreSQL)."
date:   2026-11-30 07:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, RDS]
image: assets/images/post_252/aws-rds-aurora.png
series: aws-services
---
[Bài trước](/aws-services-part-28/) mình đã có RDS với các engine quen thuộc. <mark>Aurora</mark> nằm trong cùng họ RDS nhưng là engine do AWS thiết kế lại cho môi trường cloud, tương thích với MySQL và PostgreSQL.

#### Là gì và giải quyết vấn đề gì
RDS thông thường chạy MySQL hay PostgreSQL nguyên bản trên một máy có ổ đĩa gắn kèm. Aurora tách **phần tính toán** khỏi **phần lưu trữ**: dữ liệu nằm ở một lớp lưu trữ chung, được tự động nhân bản qua nhiều AZ, còn các instance chỉ lo xử lý truy vấn. Nhờ vậy việc failover nhanh hơn, thêm bản đọc không phải sao chép lại dữ liệu, và dung lượng tự tăng dần theo nhu cầu thay vì phải cấp trước. Code ứng dụng gần như không đổi, vì bạn vẫn kết nối bằng driver MySQL hoặc PostgreSQL.

#### Khái niệm cần nhớ
- <mark>Aurora cluster</mark>: một cụm gồm một **writer instance** và tối đa nhiều **reader instance**, dùng chung lớp lưu trữ.
- <mark>Cluster volume</mark>: lớp lưu trữ chung, tự nhân bản dữ liệu qua nhiều AZ và tự lớn lên.
- <mark>Cluster endpoint</mark> và <mark>reader endpoint</mark>: địa chỉ để ghi (luôn trỏ tới writer) và địa chỉ để đọc (chia đều giữa các reader). Ứng dụng nên tách đọc, ghi theo hai endpoint này.
- <mark>Aurora Serverless v2</mark>: instance tự co giãn năng lực tính toán theo tải, hợp với tải biến động.
- <mark>Global database</mark>: nhân bản sang Region khác để phục vụ người dùng ở xa hoặc khôi phục thảm họa.

| | RDS thông thường | Aurora |
|---|---|---|
| Lưu trữ | Ổ đĩa gắn với instance, cấp trước | Lớp lưu trữ chung, tự lớn |
| Bản sao đọc | Sao chép dữ liệu sang instance riêng | Dùng chung lưu trữ, thêm nhanh |
| Failover | Có, thường chậm hơn | Thường nhanh hơn |
| Giá | Thường rẻ hơn ở quy mô nhỏ | Thường cao hơn, đáng khi cần tính năng |

#### Khi nào dùng, khi nào không
**Dùng** khi cần độ sẵn sàng cao, nhiều reader, tải đọc lớn, tải biến động (với Serverless v2), hoặc cần global database. Cũng hợp khi database là phần lõi của hệ thống và ngân sách cho phép.

**Chưa cần** cho dự án nhỏ, tải thấp, nơi RDS PostgreSQL hoặc MySQL thông thường đã dư sức và rẻ hơn. Cũng không phải lựa chọn khi cần engine mà Aurora không hỗ trợ, như Oracle hay SQL Server.

#### Chi phí
Mô hình chung: tính theo **giờ chạy instance** (hoặc theo đơn vị năng lực tiêu thụ với Serverless v2), cộng **dung lượng lưu trữ thực dùng**, cộng **số lượt thao tác I/O** hoặc một cấu hình giá thay thế gộp I/O vào giá cố định; cộng sao lưu và traffic ra ngoài. Thêm reader là thêm tiền instance. Vì nhiều biến số, hãy dùng công cụ tính giá của AWS cho tải thực tế thay vì ước chừng.

#### Lưu ý khi làm thật
- Tương thích không có nghĩa giống hệt: một số tính năng, tham số, extension của MySQL hay PostgreSQL gốc có thể khác hoặc không có. Kiểm tra trước khi chuyển.
- Dùng đúng endpoint: ghi vào cluster endpoint, đọc ở reader endpoint. Ghi nhầm vào reader sẽ lỗi.
- Với Serverless v2, đặt mức năng lực tối thiểu và tối đa hợp lý; tối thiểu quá thấp có thể làm phản hồi chậm khi tải bật lên đột ngột.
- Như RDS: private subnet, security group chặt, bảo vệ chống xóa, thử khôi phục sao lưu.
- Theo dõi chi phí I/O và số reader; hóa đơn có thể tăng âm thầm.

#### Tóm tắt
- <mark>Aurora</mark> là engine do AWS thiết kế, tách tính toán khỏi lưu trữ, tương thích MySQL và PostgreSQL.
- Mạnh ở failover nhanh, thêm reader dễ, lưu trữ tự lớn; đổi lại thường đắt hơn RDS thường.
- Chọn khi cần sẵn sàng cao và co giãn, còn dự án nhỏ thì RDS thông thường là đủ.

Bài tiếp theo: [ElastiCache Redis](/aws-services-part-30/)
