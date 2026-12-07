---
layout: post
title:  "235. AWS cho backend developer (Bài 40: CodeCommit – Git repository do AWS quản lý)."
date:   2026-11-30 04:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CodeCommit]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 40
---
[Bài trước](/aws-services-part-11/) là <mark>CodeBuild</mark>. Bài này nói về chỗ chứa code mà các dịch vụ CI/CD của AWS có thể lấy source: **CodeCommit**.

#### Là gì và giải quyết vấn đề gì
<mark>CodeCommit</mark> là dịch vụ Git repository được AWS quản lý. Nó dùng giao thức Git bình thường, nên bạn clone, push, pull, tạo branch, pull request như với GitHub hay GitLab. Điểm khác là mọi thứ gắn với tài khoản AWS: quyền truy cập đi qua <mark>IAM</mark>, repo được mã hoá khi lưu, và nó nằm cùng chỗ với phần còn lại của hạ tầng.

So với việc tự dựng GitLab trên VPS (phải lo nâng cấp, backup, đĩa), CodeCommit không có server nào để bạn chăm. Tuy vậy, về tính năng cộng tác nó khá giản dị so với GitHub.

**Lưu ý về tình trạng dịch vụ**: tháng 7/2024 AWS ngừng nhận khách hàng mới cho CodeCommit, nhưng ngày 24/11/2025 đã đưa dịch vụ **trở lại GA** và mở lại cho tài khoản mới. Bạn có thể đọc tài liệu cũ hoặc bài blog nói CodeCommit "đã khai tử"; thông tin đó không còn đúng.

#### Khái niệm cần nhớ
- **Repository**: kho Git, mỗi repo có URL clone qua HTTPS hoặc SSH.
- **Xác thực qua IAM**: dùng Git credentials riêng cho IAM user, hoặc SSH key, hoặc credential helper dựa trên IAM role. Không có "tài khoản CodeCommit" tách biệt.
- **Pull request và approval rule**: có thể bắt buộc số người duyệt trước khi merge.
- **Trigger và thông báo**: gửi sự kiện (push, tạo nhánh) sang <mark>SNS</mark> hoặc <mark>EventBridge</mark> để kích hoạt pipeline.
- **Mã hoá bằng KMS**: dữ liệu repo được mã hoá lúc lưu.

#### Khi nào dùng, khi nào không

| Tiêu chí | CodeCommit | GitHub / GitLab |
|---|---|---|
| Quyền qua IAM, không tài khoản ngoài | Mạnh | Cần cấu hình OIDC hoặc token |
| Tích hợp CodePipeline | Gốc | Dùng được qua kết nối |
| Review code, issue, wiki, hệ sinh thái | Hạn chế | Rất phong phú |
| Cộng đồng, tài liệu, người biết dùng | Ít | Nhiều |

Dùng khi yêu cầu bắt buộc code phải nằm trong ranh giới tài khoản AWS của công ty. Không dùng khi team cần trải nghiệm cộng tác tốt (review, issue, hệ sinh thái action).

#### Chi phí
Mô hình thường là tính theo số **người dùng hoạt động** mỗi tháng, kèm hạn mức nhất định về số repo, dung lượng và số request Git, vượt hạn mức thì tính thêm. Chi tiết và điều kiện hiện hành bạn xem trên trang giá của AWS thay vì tin con số nhớ lại.

#### Lưu ý khi làm thật
- **Quên cấp quyền IAM** (ví dụ thiếu quyền kéo code) khiến CodeBuild hoặc CodePipeline không đọc được repo.
- **Credential Git của IAM user** là thông tin nhạy cảm: đừng commit, đừng chia sẻ chung.
- Không có giao diện review mạnh như GitHub nên quy trình duyệt code cần thống nhất rõ.
- Nên có phương án backup hoặc mirror sang nơi khác nếu repo quan trọng.

#### Tóm tắt
- CodeCommit là Git hosting do AWS quản lý, xác thực bằng IAM.
- Hợp khi cần giữ code trong tài khoản AWS và nối thẳng vào CI/CD của AWS.
- Kém GitHub/GitLab ở tính năng cộng tác.
- Đã mở lại cho tài khoản mới từ 11/2025, sau một thời gian tạm ngừng.
