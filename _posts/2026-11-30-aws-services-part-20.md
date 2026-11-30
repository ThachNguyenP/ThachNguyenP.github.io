---
layout: post
title:  "243. AWS service cơ bản (Bài 20: ECR – kho lưu Docker image riêng trên AWS)."
date:   2026-11-30 06:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ECR]
image: assets/images/post_243/aws-ecr.png
series: aws-services
---
[Bài trước](/aws-services-part-19/) là <mark>EC2 Instance</mark>. Bài này về chỗ chứa Docker image: **ECR**.

#### Là gì và giải quyết vấn đề gì
Build xong Docker image thì phải cất ở đâu đó để máy chủ kéo về chạy. Docker Hub dùng được nhưng có giới hạn kéo với tài khoản ẩn danh và image riêng thì phải trả tiền; tự dựng registry trên VPS thì phải lo đĩa, TLS, xác thực, backup. <mark>ECR</mark> (Elastic Container Registry) là **registry Docker do AWS quản lý**: bạn đẩy và kéo image bằng giao thức Docker chuẩn, quyền truy cập đi qua <mark>IAM</mark>, và các dịch vụ như ECS, EKS, <mark>CodeBuild</mark> tích hợp sẵn.

#### Khái niệm cần nhớ
- **Repository**: mỗi ứng dụng thường một repo; trong repo chứa nhiều phiên bản image phân biệt bằng **tag** và **digest**.
- **Địa chỉ registry**: theo dạng riêng cho mỗi tài khoản và Region, nên image ở Region nào thì kéo gần Region đó nhanh và rẻ hơn.
- **Xác thực**: lấy token tạm thời từ AWS (thời hạn ngắn) để đăng nhập Docker, không dùng mật khẩu cố định. Máy chạy ECS dùng IAM role để kéo.
- **Lifecycle policy**: quy tắc tự xoá image cũ (ví dụ chỉ giữ N bản mới nhất hoặc xoá image chưa gắn tag sau một thời gian).
- **Quét lỗ hổng và mã hoá**: có quét image tìm lỗ hổng đã biết (cơ bản hoặc nâng cao qua Amazon Inspector), image mã hoá khi lưu. Ngoài ra có **replication** sang Region hoặc tài khoản khác, và **tag immutability** để cấm ghi đè tag.

#### Khi nào dùng, khi nào không

| Tình huống | ECR | Lựa chọn khác |
|---|---|---|
| Chạy ECS/EKS/Lambda container trên AWS | Rất hợp | |
| Muốn phân quyền kéo/đẩy bằng IAM | Hợp | |
| Cần registry chung nhiều đám mây, giao diện phong phú | Cân nhắc | Harbor, GitHub Container Registry... |
| Image công khai cho cộng đồng | Có Public ECR | Docker Hub |

#### Chi phí
Tính theo **dung lượng lưu trữ** image mỗi tháng và **lưu lượng truyền dữ liệu ra** (kéo ra ngoài Region hoặc ra internet; kéo trong cùng Region về dịch vụ AWS thường không tốn phí truyền). Có thể có hạn mức miễn phí cho tài khoản mới. Quét nâng cao và replication có thể tính thêm. Xem trang giá để rõ.

#### Lưu ý khi làm thật
- **Không đặt lifecycle policy**: image phình ra theo từng lần build, tiền lưu trữ tăng đều.
- **Dùng tag mutable như latest** cho production: khó biết đang chạy bản nào, khó rollback. Nên tag theo mã commit hoặc phiên bản, cân nhắc bật immutability.
- **Token đăng nhập hết hạn**: script CI cần đăng nhập lại mỗi lần chạy.
- **Thiếu quyền**: cần quyền kéo cho execution role của ECS, quyền đẩy cho service role của CodeBuild. Lỗi "không có quyền" là phổ biến nhất.
- **Kéo qua NAT Gateway** từ private subnet gây tốn phí xử lý dữ liệu; dùng VPC endpoint cho ECR (và S3) để tiết kiệm và an toàn hơn.
- **Image lớn**: làm chậm khởi động và tốn lưu trữ; dùng base image gọn, multi-stage build.

#### Tóm tắt
- ECR là registry Docker riêng do AWS quản lý, tích hợp IAM và các dịch vụ container.
- Trả tiền theo dung lượng và truyền dữ liệu ra.
- Luôn đặt lifecycle policy và tag có ý nghĩa.
- Dùng VPC endpoint để kéo image từ private subnet cho gọn chi phí.

Bài tiếp theo: [ECS](/aws-services-part-21/)
