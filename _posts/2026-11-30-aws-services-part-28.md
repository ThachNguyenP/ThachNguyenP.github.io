---
layout: post
title:  "251. AWS service cơ bản (Bài 28: RDS – database quan hệ có người trông giúp)."
date:   2026-11-30 07:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, RDS]
image: assets/images/post_251/aws-rds.png
series: aws-services
---
[Bài trước](/aws-services-part-27/) nói về tìm kiếm. Quay lại nền tảng của hầu hết ứng dụng: database quan hệ, và <mark>RDS</mark> là cách AWS giúp bạn khỏi tự trông nó.

#### Là gì và giải quyết vấn đề gì
Tự chạy PostgreSQL hay MySQL trên VPS thì tôi phải lo hết: cài đặt, vá lỗi bảo mật, sao lưu hằng đêm (và kiểm tra bản sao lưu có khôi phục được không), theo dõi đĩa, dựng bản dự phòng khi máy chết. <mark>RDS</mark> (Relational Database Service) là dịch vụ database quan hệ được quản lý: AWS lo máy, hệ điều hành, vá, sao lưu, và các tính năng sẵn sàng cao. Bạn vẫn dùng đúng engine quen thuộc: PostgreSQL, MySQL, MariaDB, Oracle, SQL Server (và Aurora, bài sau).

Điều bạn **không** có: quyền truy cập hệ điều hành của máy chạy database. Đổi lại bạn không phải trông nó.

#### Khái niệm cần nhớ
- <mark>DB instance</mark>: một máy database, chọn engine, phiên bản và loại instance (CPU, RAM).
- <mark>Multi-AZ</mark>: AWS giữ một bản dự phòng đồng bộ ở AZ khác; máy chính hỏng thì tự chuyển sang (failover). Mục đích là **sẵn sàng**, không phải tăng tốc đọc.
- <mark>Read replica</mark>: bản sao bất đồng bộ dùng để **chia tải đọc** (báo cáo, truy vấn nặng). Có thể trễ so với bản chính.
- <mark>Automated backup</mark> và <mark>snapshot</mark>: sao lưu tự động theo thời gian lưu giữ bạn đặt, cho phép khôi phục về một thời điểm; snapshot thủ công giữ đến khi bạn xóa.
- <mark>Subnet group</mark> và <mark>security group</mark>: đặt database trong private subnet và chỉ cho ứng dụng kết nối.

| | Multi-AZ | Read replica |
|---|---|---|
| Mục đích | Chịu lỗi, sẵn sàng cao | Chia tải đọc |
| Đồng bộ | Đồng bộ | Bất đồng bộ |
| Có thể đọc trực tiếp | Thường không (với kiểu cơ bản) | Có |

#### Khi nào dùng, khi nào không
**Dùng** khi ứng dụng cần database quan hệ với giao dịch và truy vấn SQL, mà bạn không muốn tự vận hành. Đây là lựa chọn mặc định cho hầu hết ứng dụng web.

**Cân nhắc khác** khi cần co giãn đọc ghi cực lớn hoặc ghi nhận dữ liệu dạng khóa-giá trị (DynamoDB), khi cần tính năng phụ thuộc quyền truy cập hệ điều hành, hoặc khi muốn hiệu năng và độ bền cao hơn trong cùng họ MySQL/PostgreSQL (Aurora).

#### Chi phí
Mô hình chung: tính theo **giờ chạy của instance** (theo cỡ máy), cộng **dung lượng lưu trữ** cấp phát, cộng sao lưu vượt phần được tặng theo dung lượng database, cộng traffic ra ngoài. Bật Multi-AZ gần như nhân đôi chi phí instance. Với giấy phép thương mại (Oracle, SQL Server) còn phí giấy phép.

#### Lưu ý khi làm thật
- Đặt database trong **private subnet**, không bật truy cập công khai; chỉ mở security group cho ứng dụng.
- Bật Multi-AZ cho production, nhưng đừng nhầm nó với sao lưu: xóa nhầm dữ liệu sẽ được nhân bản sang bản dự phòng ngay.
- Đặt thời gian lưu sao lưu hợp lý và thử khôi phục thật ít nhất một lần.
- Bật bảo vệ chống xóa (deletion protection) và giữ snapshot cuối khi xóa instance.
- Kết nối chạm trần khi nhiều task hoặc Lambda cùng mở kết nối; cân nhắc connection pool, hoặc dùng RDS Proxy.
- Giám sát dung lượng đĩa, CPU, số kết nối bằng CloudWatch alarm; bật lưu trữ tự động mở rộng nếu phù hợp.

#### Tóm tắt
- <mark>RDS</mark> là database quan hệ do AWS quản lý, bạn bỏ được việc vá, sao lưu, dự phòng.
- Multi-AZ để chịu lỗi, read replica để chia tải đọc, hai thứ này khác nhau.
- Giữ database trong private subnet, và thử khôi phục sao lưu trước khi cần đến nó.

Bài tiếp theo: [Aurora](/aws-services-part-29/)
