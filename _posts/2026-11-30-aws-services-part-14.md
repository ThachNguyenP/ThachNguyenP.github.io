---
layout: post
title:  "237. AWS service cơ bản (Bài 14: CodePipeline – nối source, build, deploy thành một dây chuyền)."
date:   2026-11-30 05:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CodePipeline]
image: assets/images/post_237/aws-codepipeline.png
series: aws-services
---
[Bài trước](/aws-services-part-13/) là <mark>CodeDeploy</mark>. Có source, có build, có deploy rồi, vậy ai nối chúng lại thành một quy trình tự chạy? Đó là **CodePipeline**.

#### Là gì và giải quyết vấn đề gì
<mark>CodePipeline</mark> là dịch vụ **điều phối** quy trình phát hành. Bạn định nghĩa một chuỗi các **stage** (giai đoạn), mỗi stage gồm các **action**. Có thay đổi ở source thì pipeline tự chạy lần lượt: lấy code, build, test, duyệt tay nếu cần, rồi deploy. Nó giống một dây chuyền: bản thân nó không build hay deploy, mà gọi các dịch vụ khác như <mark>CodeBuild</mark>, <mark>CodeDeploy</mark>, ECS, CloudFormation làm việc đó.

Trước đây tôi gom các bước này vào một script dài trên VPS và rất khó nhìn thấy "bản nào đang ở bước nào". Pipeline cho bạn giao diện nhìn rõ từng stage xanh hay đỏ.

#### Khái niệm cần nhớ
- **Pipeline, stage, action**: pipeline gồm nhiều stage chạy tuần tự; trong stage có action chạy tuần tự hoặc song song.
- **Artifact**: đầu ra của một action trở thành đầu vào của action sau, được lưu trong một bucket <mark>S3</mark> (artifact store).
- **Source action**: lấy code từ CodeCommit, S3, <mark>ECR</mark>, hoặc từ GitHub, GitLab, Bitbucket thông qua kết nối (connection).
- **Manual approval**: dừng pipeline chờ người duyệt, hay dùng trước khi lên production.
- **Service role**: <mark>IAM Role</mark> để pipeline gọi các dịch vụ khác. Mỗi action cũng có thể có role riêng.

#### Khi nào dùng, khi nào không

| Tình huống | CodePipeline | Lựa chọn khác |
|---|---|---|
| Toàn bộ nằm trên AWS, muốn nối các dịch vụ Code* | Hợp | |
| Cần giao diện trực quan cho quy trình nhiều môi trường, có duyệt tay | Hợp | |
| Đã dùng GitHub Actions cho cả build lẫn deploy, mọi thứ ổn | Không bắt buộc | Giữ nguyên |
| Quy trình rất phức tạp, nhiều logic rẽ nhánh | Cân nhắc | Công cụ CI/CD chuyên dụng |

#### Chi phí
Tính theo **pipeline**: pipeline đang hoạt động thì tính phí theo tháng, có một hạn mức miễn phí cho số pipeline nhất định và các loại pipeline khác nhau có cách tính khác nhau. Chưa kể tiền các dịch vụ mà pipeline gọi (CodeBuild theo phút, S3 cho artifact...). Hãy xem trang giá hiện hành vì AWS đã có nhiều loại pipeline với cách tính riêng.

#### Lưu ý khi làm thật
- **Quên dọn pipeline thừa** (thử nghiệm xong bỏ đó): vẫn bị tính phí mỗi tháng.
- **Quyền của service role không đủ** là nguyên nhân thất bại hay gặp nhất, nhất là khi pipeline chạy xuyên tài khoản (cần thêm quyền với bucket artifact và khoá mã hoá <mark>KMS</mark>).
- **Pipeline không khớp với nhánh**: cấu hình sai nhánh nên commit mới không kích hoạt gì.
- **Kết nối GitHub (connection) ở trạng thái chờ**: cần bước xác nhận thủ công trong console trước khi dùng được.
- Đặt manual approval ở môi trường production, nhưng nhớ có người nhận thông báo kẻo pipeline treo hoài.

#### Tóm tắt
- CodePipeline là bộ điều phối nối source, build, test, deploy thành dây chuyền tự chạy.
- Nó không tự làm việc nặng mà gọi các dịch vụ khác.
- Trả tiền theo pipeline, nhớ dọn pipeline không dùng.
- Phần lớn lỗi nằm ở quyền IAM và cấu hình source.

Bài tiếp theo: [DAX](/aws-services-part-15/)
