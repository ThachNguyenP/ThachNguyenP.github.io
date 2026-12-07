---
layout: post
title:  "356. AWS cho backend developer (Bài 1: Cloud và AWS cho người mới, lộ trình chứng chỉ)."
date:   2026-12-07 09:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Cloud, Certification]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 1
---
Series này dành cho backend developer đã viết API, đã deploy lên một VPS hoặc chưa, nhưng chưa làm việc nhiều với cloud. Đọc hết series, bạn sẽ đưa được một backend thật lên AWS, biết service nào dùng vào việc gì, biết tiền đi đâu, và có đủ kiến thức để thi chứng chỉ AWS. Bài đầu tiên chưa đụng vào service nào cả: nó trả lời câu hỏi "cloud khác VPS ở đâu", giới thiệu vài khái niệm mà bài nào sau này cũng dùng, và vạch lộ trình học.

> **Trong bài này**
> - Bạn sẽ biết: cloud là gì theo cách AWS định nghĩa, Region và Availability Zone, mô hình trách nhiệm chung, AWS tính tiền ra sao, nên thi chứng chỉ nào trước.
> - Lab: 10 phút, đo độ trễ từ máy bạn tới vài Region. Không cần tài khoản AWS, không tốn tiền.
> - Đề thi: CLF-C02 Domain 1 (Cloud Concepts), Domain 2 (phần shared responsibility), Domain 4 (mô hình giá).

#### Từ VPS lên cloud

Nếu bạn từng thuê một VPS, bạn đã dùng cloud ở mức thấp nhất: thuê một máy ảo theo tháng. AWS cũng cho thuê máy ảo (EC2), nhưng đó chỉ là một trong vài trăm service. Phần lớn giá trị nằm ở những service **managed**: database có người vá và backup giúp (RDS), hàng đợi không cần cài broker (SQS), chạy code không cần server (Lambda), lưu file không lo đầy đĩa (S3).

| | VPS | AWS |
|---|---|---|
| Đơn vị thuê | Một máy, trả theo tháng | Từng service, trả theo giây, giờ, request hoặc GB |
| Mở rộng | Đổi gói, chờ, đôi khi phải chuyển máy | Thêm máy hoặc tăng cấu hình bằng một lệnh, tự co giãn theo tải |
| Database, hàng đợi, cache | Tự cài lên máy, tự vá, tự backup | Có bản managed, AWS lo vá và dự phòng |
| Mạng | Một IP công khai | Mạng riêng (VPC), subnet public và private, tường lửa theo từng tài nguyên |
| Quyền truy cập | SSH key, mật khẩu | IAM: phân quyền tới từng API, từng tài nguyên |
| Hoá đơn | Cố định, dễ đoán | Theo mức dùng, dễ tăng bất ngờ nếu quên tắt |

Dòng cuối là lý do series này luôn có phần **chi phí** và **dọn tài nguyên** sau mỗi lab.

AWS (và đề thi CLF-C02) hay nói về **6 lợi ích của cloud**. Đọc qua một lần để nhận ra khi gặp trong đề:

1. Đổi chi phí đầu tư trước (mua server) thành chi phí theo mức dùng.
2. Hưởng lợi từ quy mô lớn: AWS mua phần cứng số lượng khổng lồ nên giá mỗi đơn vị thấp hơn bạn tự mua.
3. Không phải đoán trước công suất: thiếu thì thêm, thừa thì bớt.
4. Nhanh hơn: tạo server mới mất vài phút thay vì vài tuần.
5. Không tốn tiền vận hành data center.
6. Ra toàn cầu trong vài phút: đặt hệ thống ở Region gần người dùng.

Thêm hai cách phân loại hay xuất hiện trong đề:

- **Mô hình dịch vụ**: <mark>IaaS</mark> (bạn thuê hạ tầng, tự lo hệ điều hành trở lên, ví dụ EC2), <mark>PaaS</mark> (bạn chỉ đưa code, nền tảng lo phần còn lại, ví dụ Elastic Beanstalk), <mark>SaaS</mark> (dùng phần mềm hoàn chỉnh, ví dụ Gmail).
- **Mô hình triển khai**: **cloud** (toàn bộ trên cloud), **hybrid** (một phần ở data center của công ty, một phần trên cloud), **on-premises** (tất cả ở data center riêng).

#### Region, Availability Zone và edge location

![Region chứa nhiều Availability Zone, người dùng đi qua edge location gần nhất]({{ site.baseurl }}/assets/images/post_356/region-az-edge.svg)

- **Region**: một khu vực địa lý có hạ tầng AWS, ví dụ <mark>ap-southeast-1</mark> (Singapore), <mark>us-east-1</mark> (Bắc Virginia). Phần lớn tài nguyên bạn tạo thuộc về **một Region**: tạo EC2 ở Singapore thì không thấy nó khi console đang chọn Tokyo. Đây là lỗi "tôi vừa tạo mà biến đâu mất" mà người mới nào cũng gặp.
- **Availability Zone (AZ)**: mỗi Region có nhiều AZ (thường từ 3 trở lên), mỗi AZ là một hoặc nhiều data center có điện, làm mát và mạng riêng, đặt cách nhau đủ xa để một sự cố (mất điện, lũ) không kéo sập cả Region. Tên AZ có dạng <mark>ap-southeast-1a</mark>.
- **Edge location**: hàng trăm điểm đặt khắp thế giới, gần người dùng hơn Region. CloudFront (CDN) và Route 53 (DNS) chạy ở đây.
- Một số service là **global**, không thuộc Region nào: IAM, Route 53, CloudFront.

Chọn Region dựa trên 4 tiêu chí (đề CLF hỏi đúng 4 ý này):

1. **Tuân thủ pháp lý**: dữ liệu có bắt buộc nằm ở một quốc gia nào không.
2. **Độ trễ** tới người dùng.
3. **Service có sẵn** ở Region đó không: service mới thường ra ở <mark>us-east-1</mark> trước.
4. **Giá**: cùng một service, giá mỗi Region khác nhau.

Người dùng ở Việt Nam thường chọn Singapore. Khu vực Đông Nam Á còn vài Region mới hơn (Jakarta, Malaysia, Thái Lan); lab dưới đây giúp bạn tự đo thay vì đoán. Trong series này mọi lab dùng <mark>ap-southeast-1</mark>.

#### Mô hình trách nhiệm chung

Trên VPS, nhà cung cấp lo phần cứng còn bạn lo mọi thứ từ hệ điều hành trở lên. AWS chia trách nhiệm theo nguyên tắc: **AWS bảo mật "của" cloud, bạn bảo mật "trong" cloud**.

![AWS lo hạ tầng, bạn lo dữ liệu, IAM, cấu hình và những gì bạn cài lên]({{ site.baseurl }}/assets/images/post_356/shared-responsibility.svg)

Ranh giới dịch chuyển tuỳ service:

| Việc | EC2 | RDS | Lambda |
|---|---|---|---|
| Phần cứng, data center | AWS | AWS | AWS |
| Vá hệ điều hành | **Bạn** | AWS | AWS |
| Vá database engine, runtime | **Bạn** (nếu tự cài) | AWS (trong cửa sổ bảo trì bạn chọn) | AWS |
| Security Group, mạng | **Bạn** | **Bạn** | **Bạn** (nếu chạy trong VPC) |
| Ai được truy cập (IAM, user DB) | **Bạn** | **Bạn** | **Bạn** |
| Dữ liệu và mã hoá | **Bạn** | **Bạn** | **Bạn** |

Câu hỏi kiểu "ai chịu trách nhiệm vá hệ điều hành của EC2" hay "ai bảo vệ vật lý data center" gần như chắc chắn có trong đề CLF.

#### AWS tính tiền thế nào

Ba nguyên tắc chung:

- **Trả theo mức dùng** (pay-as-you-go): máy chạy bao lâu, lưu bao nhiêu GB, bao nhiêu request.
- **Cam kết thì rẻ hơn**: cam kết dùng 1 hoặc 3 năm (Savings Plans, Reserved Instances) được giảm giá đáng kể so với trả theo giờ.
- **Dùng nhiều thì đơn giá giảm**: ví dụ S3 và băng thông có bậc giá.

Mấy điều người mới hay bất ngờ:

- **Dữ liệu đi vào AWS thường miễn phí, dữ liệu đi ra Internet thì tính tiền.** Truyền giữa các AZ cũng có phí.
- Có những thứ **tính tiền theo giờ dù không ai dùng**: NAT Gateway, load balancer, database, địa chỉ IPv4 công khai. Lab xong không xoá là hoá đơn chạy tiếp.
- **Free Tier** đã đổi từ tháng 7/2025: tài khoản mới nhận credit dùng thử và có thể chọn gói Free trong 6 tháng; một số service có mức miễn phí hằng tháng không hết hạn. Bài 2 nói chi tiết và cách đặt cảnh báo chi phí trước khi làm bất cứ lab nào.

Mọi con số giá trong series đều trỏ về trang giá của AWS hoặc [AWS Pricing Calculator](https://calculator.aws/), vì giá thay đổi và khác nhau giữa các Region.

#### Lab: đo độ trễ tới các Region

Không cần tài khoản. Mỗi Region có một endpoint công khai của DynamoDB trả lời đường dẫn <mark>/ping</mark>; ta đo thời gian bắt tay TCP tới đó, xấp xỉ độ trễ mạng từ máy bạn.

```bash
for r in ap-southeast-1 ap-southeast-3 ap-southeast-5 ap-southeast-7 ap-northeast-1 us-east-1; do
  curl -s -o /dev/null -w "$r\t%{time_connect}s\n" "https://dynamodb.$r.amazonaws.com/ping"
done
```

Mỗi dòng là tên Region và số giây để mở kết nối, con số phụ thuộc mạng của bạn:

```
ap-southeast-1	0.xxxxxxs
ap-southeast-3	0.xxxxxxs
ap-southeast-5	0.xxxxxxs
ap-southeast-7	0.xxxxxxs
ap-northeast-1	0.xxxxxxs
us-east-1	0.xxxxxxs
```

Từ Đông Nam Á, các Region trong khu vực thường cho số nhỏ nhất, còn <mark>us-east-1</mark> cao gấp vài lần vì phải đi qua Thái Bình Dương.

Chạy lại vài lần rồi lấy số nhỏ nhất. Đây là một trong 4 tiêu chí chọn Region; ba tiêu chí còn lại bạn tra trên trang của AWS (danh sách service theo Region, trang giá).

Lab này không tạo tài nguyên nào, không cần dọn.

#### Lộ trình chứng chỉ

Có hơn chục chứng chỉ AWS. Với một junior backend developer, tôi đề xuất thứ tự:

| Bước | Chứng chỉ | Mã đề hiện hành | Vì sao |
|---|---|---|---|
| 1 (tuỳ chọn) | Cloud Practitioner | **CLF-C02** | Nền tảng, dễ nhất, hỏi khái niệm, bảo mật, giá. Hợp nếu bạn chưa biết gì về cloud và muốn có mục tiêu sớm |
| 2 (mục tiêu chính) | Solutions Architect – Associate | **SAA-C03** | Chứng chỉ được nhà tuyển dụng biết tới nhiều nhất; hỏi cách ghép service thành hệ thống an toàn, chịu lỗi, nhanh, rẻ |
| 3 | Developer – Associate | **DVA-C03** | Sát việc hằng ngày của backend: SDK, Lambda, API Gateway, DynamoDB, CI/CD, debug. Trùng khá nhiều kiến thức với SAA |

Thông tin đề (kiểm tra ngày 7/12/2026, xem lại trang chính thức trước khi đăng ký vì AWS cập nhật đề định kỳ):

| | CLF-C02 | SAA-C03 | DVA-C03 |
|---|---|---|---|
| Số câu, thời gian | 65 câu, 90 phút | 65 câu, 130 phút | 65 câu, 130 phút |
| Điểm đạt (thang 100–1000) | 700 | 720 | 720 |
| Domain và tỷ trọng | D1 Cloud Concepts 24%<br>D2 Security and Compliance 30%<br>D3 Cloud Technology and Services 34%<br>D4 Billing, Pricing, and Support 12% | D1 Design Secure Architectures 30%<br>D2 Design Resilient Architectures 26%<br>D3 Design High-Performing Architectures 24%<br>D4 Design Cost-Optimized Architectures 20% | D1 Development with AWS Services 30%<br>D2 Security 26%<br>D3 Testing and Deployment 22%<br>D4 Troubleshooting and Optimization 22% |

Vài điều nên biết:

- Trong 65 câu có 15 câu thử nghiệm không tính điểm, bạn không biết câu nào.
- Đề Developer đã chuyển từ DVA-C02 sang **DVA-C03** (ngày thi cuối của C02 là 30/11/2026). Tài liệu ôn cũ vẫn dùng được phần lớn, nhưng C03 có thêm nội dung về kiểm thử và công cụ phát triển có AI hỗ trợ.
- Người không nói tiếng Anh bản ngữ có thể xin thêm 30 phút, phải đăng ký trước khi đặt lịch thi.
- Có một chứng chỉ AWS rồi thì được giảm 50% phí cho lần thi tiếp theo.

Trong series, đầu mỗi bài ghi rõ bài đó thuộc domain nào, ví dụ "SAA D1" là domain 1 của SAA-C03. Cuối bài có câu hỏi ôn tập theo kiểu tình huống của đề thật.

#### Cách dùng series này

Series chia 8 phần, theo thứ tự bạn sẽ cần khi đưa một backend lên AWS:

| Phần | Bài | Nội dung |
|---|---|---|
| 0. Khởi động | 1–5 | Khái niệm, tài khoản an toàn, CLI và SDK, IAM |
| 1. Mạng và máy chủ | 6–13 | VPC, Security Group, EC2, Elastic IP, ALB, Auto Scaling, Route 53, ACM |
| 2. Lưu trữ và dữ liệu | 14–20 | S3, CloudFront, RDS, Aurora, ElastiCache, DynamoDB, DAX |
| 3. Bảo mật và cấu hình | 21–23 | Parameter Store và Secrets Manager, KMS, CloudTrail |
| 4. Container | 24–26 | ECR, ECS, ECS Auto Scaling |
| 5. Serverless và bất đồng bộ | 27–33 | Lambda, API Gateway, SQS, SNS, EventBridge, SES, Batch |
| 6. Quan sát hệ thống | 34–37 | CloudWatch Logs, metric filter, alarm, OpenSearch |
| 7. CI/CD và hạ tầng dạng code | 38–44 | CloudFormation/SAM/CDK, OIDC, CodeCommit, CodeBuild, CodeDeploy, CodePipeline, Blue/Green |
| 8. Tổng kết và ôn thi | 45–48 | Kiến trúc tổng thể, Well-Architected, ôn CLF, SAA, DVA |

**Ví dụ xuyên suốt** là một todo API nhỏ viết bằng Python (chính là app trong series [DevOps từ số 0]({{ site.baseurl }}/devops-nen-tang/)). Qua từng phần, app được chuyển dần lên AWS: backup dữ liệu lên S3, chạy trên EC2 sau load balancer có HTTPS, dữ liệu chuyển vào RDS, việc nặng đẩy qua SQS, đóng gói container chạy trên ECS, rồi có thêm bản serverless và pipeline CI/CD. Bài nào cần code đều có đủ code, nên bạn không bắt buộc phải đọc series DevOps trước.

**Lab** chủ yếu dùng AWS CLI, vì lệnh copy được, chạy lại được và giống cách bạn làm trong công việc. Console (giao diện web) chỉ dùng ở chỗ bắt buộc. Mỗi lab có ba phần: làm, kiểm tra kết quả, **dọn tài nguyên**. Bỏ qua phần dọn là cách nhanh nhất để nhận một hoá đơn không mong muốn.

#### Góc ôn thi

| Đề hỏi | Nghĩ tới |
|---|---|
| "Giảm độ trễ cho người dùng toàn cầu" | Edge location, CloudFront |
| "Chịu được sự cố một data center" | Triển khai trên nhiều AZ |
| "Chịu được sự cố cả một khu vực", "disaster recovery" | Nhiều Region |
| "Dữ liệu phải nằm trong quốc gia X" | Chọn Region theo tuân thủ pháp lý |
| "Ai chịu trách nhiệm ..." | Hạ tầng vật lý, phần cứng: AWS. Dữ liệu, IAM, cấu hình, OS của EC2: khách hàng |
| "Đổi chi phí cố định thành chi phí biến đổi" | Lợi ích của cloud: trade fixed expense for variable expense |

#### Câu hỏi ôn tập

**1.** Một công ty muốn ứng dụng vẫn chạy khi một data center của AWS gặp sự cố, với chi phí và độ phức tạp thấp nhất. Nên làm gì?

- A. Triển khai ở hai Region khác nhau
- B. Triển khai trên nhiều Availability Zone trong cùng một Region
- C. Dùng nhiều edge location
- D. Dùng instance có cấu hình lớn hơn

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mỗi AZ là một hoặc nhiều data center tách biệt, nên nhiều AZ đã chịu được sự cố một data center. Nhiều Region (A) cũng được nhưng đắt và phức tạp hơn mức cần. Edge location (C) dành cho CDN và DNS, không chạy ứng dụng của bạn.
</details>

**2.** Theo mô hình trách nhiệm chung, việc nào là trách nhiệm của khách hàng khi dùng Amazon EC2?

- A. Bảo trì phần cứng máy chủ
- B. Vá hệ điều hành khách (guest OS)
- C. Bảo vệ vật lý data center
- D. Vá hypervisor

<details markdown="1">
<summary>Đáp án</summary>

**B.** Với EC2, mọi thứ từ hệ điều hành trở lên là của khách hàng. A, C, D thuộc hạ tầng, là phần của AWS.
</details>

**3.** Một startup không muốn mua server trước vì chưa biết sản phẩm có người dùng hay không. Lợi ích nào của cloud giải quyết đúng nỗi lo này? (chọn 2)

- A. Đổi chi phí đầu tư trước thành chi phí theo mức dùng
- B. Không phải đoán trước công suất
- C. Hưởng lợi từ quy mô lớn
- D. Ra toàn cầu trong vài phút
- E. Bảo mật tuyệt đối

<details markdown="1">
<summary>Đáp án</summary>

**A và B.** Không mua trước (A), dùng bao nhiêu trả bấy nhiêu và tăng khi cần (B). C và D là lợi ích thật nhưng không phải nỗi lo trong câu hỏi; E không phải lợi ích AWS tuyên bố.
</details>

**4.** Khi chọn Region cho một ứng dụng, yếu tố nào **không** nằm trong các tiêu chí AWS khuyến nghị?

- A. Yêu cầu pháp lý về nơi lưu dữ liệu
- B. Độ trễ tới người dùng
- C. Số lượng edge location trong Region
- D. Giá và service có sẵn ở Region

<details markdown="1">
<summary>Đáp án</summary>

**C.** Bốn tiêu chí là tuân thủ, độ trễ, service có sẵn và giá. Edge location không thuộc về Region nào.
</details>

#### Tóm tắt

- Cloud không chỉ là thuê máy ảo; giá trị nằm ở service managed, trả theo mức dùng, co giãn nhanh.
- Region chứa nhiều AZ; hệ thống thật trải trên ít nhất 2 AZ. Phần lớn tài nguyên thuộc một Region, IAM, Route 53, CloudFront là global.
- AWS bảo mật "của" cloud, bạn bảo mật "trong" cloud: dữ liệu, IAM và cấu hình luôn là phần của bạn.
- Lộ trình chứng chỉ đề xuất: CLF-C02 (tuỳ chọn), SAA-C03, rồi DVA-C03.
- Bài tiếp theo: tạo tài khoản AWS an toàn và đặt cảnh báo chi phí trước khi làm lab đầu tiên.
