---
layout: post
title:  "250. AWS service cơ bản (Bài 27: OpenSearch – tìm kiếm và phân tích log)."
date:   2026-11-30 07:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, OpenSearch]
image: assets/images/post_250/aws-opensearch.png
series: aws-services
---
[Bài trước](/aws-services-part-26/) là code chạy theo sự kiện. Bài này nói về chỗ để tìm kiếm trong lượng dữ liệu lớn: <mark>OpenSearch</mark>.

#### Là gì và giải quyết vấn đề gì
Khi dữ liệu nhiều lên, câu lệnh tìm kiếm dạng "chứa chữ này" trong database quan hệ bắt đầu chậm và kém thông minh: không biết bỏ dấu, không xếp hạng theo độ liên quan, không gợi ý. Trước đây tôi tự cài Elasticsearch trên VPS và rất mệt vì chuyện bộ nhớ, đĩa, nâng cấp, cluster. <mark>Amazon OpenSearch Service</mark> là dịch vụ do AWS quản lý cho công cụ tìm kiếm và phân tích OpenSearch (nhánh mã nguồn mở phát triển từ Elasticsearch). AWS lo cài đặt, vá, sao lưu, nhân bản giữa các Availability Zone.

Hai việc dùng phổ biến nhất: **tìm kiếm cho ứng dụng** (ô tìm kiếm sản phẩm, bài viết) và **phân tích log** (gom log từ nhiều nơi để tìm và vẽ biểu đồ, thường kèm OpenSearch Dashboards).

#### Khái niệm cần nhớ
- <mark>Domain</mark>: một cluster OpenSearch do AWS quản lý, gồm nhiều node.
- <mark>Index</mark>: tập tài liệu cùng loại, giống như một "bảng" trong tìm kiếm.
- <mark>Shard</mark>: index được chia thành các phần để rải ra nhiều node; có bản chính và bản sao (replica).
- <mark>Node</mark>: máy trong domain. Có thể có node dữ liệu và node quản lý (master) chuyên điều phối cho domain quan trọng.
- <mark>Serverless</mark>: tùy chọn không quản domain, AWS tự co giãn theo tải, tính tiền theo mức dùng.

| | Tìm trong database quan hệ | OpenSearch |
|---|---|---|
| Tìm văn bản tự do, xếp hạng liên quan | Yếu | Mạnh |
| Giao dịch, ràng buộc toàn vẹn | Mạnh | Không phải mục đích |
| Làm nguồn dữ liệu chính | Có | Không nên |

#### Khi nào dùng, khi nào không
**Dùng** khi cần tìm kiếm văn bản đầy đủ, lọc nhiều tiêu chí, gợi ý, hoặc phân tích log và sự kiện với khối lượng lớn.

**Không dùng** làm database chính: nó không phải kho giao dịch, nên giữ dữ liệu gốc ở RDS hay DynamoDB rồi đồng bộ sang OpenSearch để tìm. Nếu chỉ cần xem log cơ bản, CloudWatch Logs đã đủ và rẻ công vận hành hơn.

#### Chi phí
Mô hình chung với domain: tính theo **giờ chạy của các node**, cộng **dung lượng lưu trữ** cấp cho dữ liệu, cộng traffic ra ngoài. Domain chạy suốt, nên đây là dịch vụ khá tốn nếu cấp dư. Bản serverless tính theo năng lực tính toán và lượng dữ liệu thực dùng, có mức tối thiểu nên cũng cần xem kỹ với tải nhỏ.

#### Lưu ý khi làm thật
- Đừng chọn số shard tùy tiện: quá nhiều shard nhỏ làm cluster nặng, và số shard chính của index khó đổi sau khi tạo.
- Với log, dùng index theo ngày và xóa hoặc chuyển dữ liệu cũ theo chính sách vòng đời; nếu không đĩa đầy rất nhanh.
- Cho production nên dùng nhiều node trải trên nhiều AZ; một node duy nhất là rủi ro mất dữ liệu và gián đoạn.
- Đặt domain trong VPC và kiểm soát truy cập chặt, không mở công khai ra internet.
- Cẩn thận khi nâng phiên bản và khi thay đổi cấu hình; một số thay đổi kích hoạt việc dựng lại node và tốn thời gian.

#### Tóm tắt
- <mark>OpenSearch</mark> là dịch vụ tìm kiếm và phân tích do AWS quản lý, mạnh về tìm văn bản và log.
- Giữ dữ liệu gốc ở database khác, OpenSearch chỉ là bản để tìm.
- Chi phí chạy theo node nên cần cấp vừa đủ, quản shard và vòng đời dữ liệu.

Bài tiếp theo: [RDS](/aws-services-part-28/)
