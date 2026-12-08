---
layout: post
title:  "224. AWS cho backend developer (Bài 1: AWS là gì, nhìn từ góc một backend developer)."
date:   2026-11-30 08:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Cloud]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 1
---
Bạn đã viết API, đã chạy nó trên laptop, có thể đã từng thuê một VPS, cài Nginx, cài Postgres và trỏ domain về. Giờ công ty nói "mình chạy trên AWS", hoặc bạn muốn tự học để đi làm. Bạn mở console AWS ra và thấy hơn 200 service, tên nào cũng lạ: EC2, VPC, IAM, S3, ECS, RDS...

Series này giúp bạn đi qua đống tên đó theo **đúng thứ tự mà một backend developer cần**: đưa API lên mạng, có domain, có HTTPS, có database, có chỗ chứa file, deploy frontend, xem log, deploy tự động. Đi hết series, bạn cũng có đủ kiến thức để thi chứng chỉ **AWS Certified Solutions Architect – Associate (SAA-C03)**.

Bài đầu tiên không có lab. Nó trả lời bốn câu hỏi: AWS khác VPS chỗ nào, máy của AWS nằm ở đâu, việc nào bạn phải lo và việc nào AWS lo, và series sẽ đi theo lộ trình nào.

> **Trong bài này**
> - Bạn sẽ hiểu: AWS khác VPS thế nào, Region và Availability Zone là gì, "mô hình trách nhiệm chung" nghĩa là gì, AWS tính tiền theo cách nào, và kiến trúc mà todo app sẽ có ở cuối series.
> - Lab: không có. Chi phí: 0 đồng.
> - Đề thi SAA-C03: kiến thức nền cho cả 4 domain.

> **Thuật ngữ trong bài**
> - **Cloud (đám mây)**: thuê tài nguyên máy tính qua Internet, dùng bao nhiêu trả bấy nhiêu, không phải mua máy.
> - **Service**: một sản phẩm của AWS, ví dụ EC2 (máy ảo), S3 (chỗ lưu file), RDS (database).
> - **Region**: một khu vực địa lý nơi AWS đặt data center, ví dụ Singapore.
> - **Availability Zone (AZ)**: một cụm data center độc lập bên trong Region.
> - **Managed service** (dịch vụ được quản lý): AWS lo phần cài đặt, vá lỗi, sao lưu; bạn chỉ dùng.
> - **Console**: trang web để bấm chuột quản lý AWS. **CLI**: công cụ dòng lệnh. **IaC**: mô tả hạ tầng bằng file code.

#### 1. Từ VPS lên AWS: những việc quen thuộc giờ làm bằng gì

Cách dễ nhất để hiểu AWS là đặt nó cạnh thứ bạn đã biết. Khi deploy một API lên VPS, bạn thường làm những việc ở cột trái. Trên AWS, mỗi việc đó có một service lo riêng:

| Trên VPS bạn làm | Trên AWS dùng | Bài |
|---|---|---|
| Thuê một máy Linux | **EC2** (máy ảo) | 12–15 |
| Mạng của nhà cung cấp, bạn không quản | **VPC** (mạng riêng do bạn thiết kế) | 8–11 |
| `ufw allow 80` | **Security Group** (tường lửa gắn vào máy) | 10 |
| Nginx đứng trước, chia request cho nhiều process | **ALB** (load balancer) | 16–17 |
| Tự thêm máy khi đông khách | **Auto Scaling** | 18–19 |
| Trỏ domain ở nhà cung cấp tên miền | **Route 53** (DNS) | 20–21 |
| Let's Encrypt + certbot | **ACM** (chứng chỉ HTTPS miễn phí) | 22 |
| Thư mục `uploads/` trên ổ đĩa | **S3** (lưu file không giới hạn) | 23–25 |
| Nginx phục vụ file frontend | **S3 + CloudFront** (CDN) | 26–27 |
| `apt install postgresql` | **RDS** (Postgres do AWS vận hành) | 28–30 |
| `apt install redis` | **ElastiCache** | 31 |
| File `.env` chứa mật khẩu | **Secrets Manager**, **Parameter Store** | 34 |
| `docker run` | **ECS Fargate** (chạy container không cần quản máy) | 38–40 |
| Cron job, worker chạy nền | **Lambda**, **SQS**, **EventBridge** | 41–46 |
| `tail -f /var/log/app.log` | **CloudWatch** | 47 |
| Script deploy bằng SSH | **GitHub Actions + OIDC**, Terraform | 48–49 |

Bạn không cần nhớ bảng này. Hãy coi nó là bản đồ: mỗi khi gặp một service lạ, tự hỏi "trên VPS, việc này mình đã làm bằng cách nào?". Câu trả lời gần như luôn có.

Khác biệt lớn nhất giữa VPS và AWS nằm ở hai điểm:

1. **Thuê theo giây, bỏ lúc nào cũng được.** Cần 10 máy trong 2 giờ để chạy thử tải? Tạo, chạy, xoá, trả tiền đúng 2 giờ. Với VPS, bạn thường thuê theo tháng.
2. **Có sẵn "người vận hành".** Thay vì tự cài Postgres, tự cấu hình backup, tự vá lỗi bảo mật, bạn dùng RDS và AWS làm các việc đó. Bạn trả thêm tiền, nhưng đổi lại không phải thức đêm khi ổ đĩa đầy.

#### 2. Ba mức "tự làm": máy ảo, container, function

Cùng một todo API, trên AWS bạn có thể chạy theo ba cách. Series sẽ đi qua cả ba theo thứ tự này:

- **EC2: bạn thuê một máy ảo.** Giống VPS. Bạn cài Python, chạy app bằng systemd, tự vá hệ điều hành. Kiểm soát được mọi thứ, nhưng việc vận hành cũng nhiều nhất.
- **ECS Fargate: bạn đưa Docker image, AWS lo máy.** Bạn không thấy máy chủ nào, không SSH vào đâu cả. Bạn chỉ nói "chạy 2 bản image này, mỗi bản 0,5 CPU và 1 GB RAM".
- **Lambda: bạn đưa một hàm, AWS gọi hàm đó khi có request.** Không có request thì không chạy và không tốn tiền. Phù hợp với việc chạy ngắn, theo sự kiện.

Hình dưới cho thấy, ứng với mỗi cách, phần việc nào bạn phải lo (cam) và phần nào AWS lo (xám):

![Bảng so sánh EC2, ECS Fargate và Lambda: dữ liệu và code luôn do bạn lo; runtime do bạn lo với EC2 và Fargate; hệ điều hành chỉ bạn lo với EC2; phần cứng luôn do AWS lo]({{ site.baseurl }}/assets/images/post_224/trach-nhiem.svg)

Ba ý cần nhớ từ hình này:

- **Hàng dưới cùng luôn là AWS.** Bạn không bao giờ phải lo ổ cứng hỏng, cháy nổ data center hay dây mạng bị đứt.
- **Hàng trên cùng luôn là bạn.** Dù dùng service "xịn" đến đâu, việc ai được đọc dữ liệu, mật khẩu có bị lộ không, bucket có lỡ để public không vẫn là trách nhiệm của bạn. Phần lớn sự cố bảo mật trên cloud nằm ở hàng này.
- **Càng sang phải, càng ít việc vận hành, nhưng cũng càng ít quyền kiểm soát.** Lambda không cho bạn chọn hệ điều hành và giới hạn mỗi lần chạy tối đa 15 phút. Không có cách nào "tốt nhất cho mọi trường hợp"; đề thi SAA rất hay hỏi chọn cách nào cho tình huống nào.

Cách AWS chia việc như vậy có tên chính thức là **Shared Responsibility Model** (mô hình trách nhiệm chung). AWS tóm tắt bằng hai câu:

- AWS chịu trách nhiệm **"security OF the cloud"**: an toàn của chính cái cloud, gồm phần cứng, mạng vật lý, toà nhà, và phần mềm chạy các service.
- Bạn chịu trách nhiệm **"security IN the cloud"**: an toàn của những gì bạn đặt vào cloud, gồm dữ liệu, cấu hình quyền, cấu hình mạng, và hệ điều hành nếu bạn dùng EC2.

#### 3. Máy của AWS nằm ở đâu: Region và Availability Zone

Khi tạo một máy EC2, bạn phải chọn nó nằm ở đâu. AWS chia thế giới thành nhiều cấp:

![Region ap-southeast-1 gồm 3 Availability Zone, mỗi AZ có nhiều data center; các Region khác tách biệt hoàn toàn; edge location là các điểm nhỏ gần người dùng]({{ site.baseurl }}/assets/images/post_224/region-az.svg)

**Region** là một khu vực địa lý, ví dụ Singapore, Tokyo, Virginia. Mỗi Region có mã riêng, ví dụ `ap-southeast-1` là Singapore. Bạn sẽ gõ mã này rất nhiều trong CLI và Terraform. Các Region **tách biệt hoàn toàn** với nhau: máy tạo ở Singapore không hiện ra khi bạn chọn Tokyo trên console. Đây là lý do số một khiến người mới hoảng hốt "máy của mình biến đâu mất": họ đang xem nhầm Region.

**Availability Zone (AZ)** là một hoặc nhiều data center trong cùng Region, có nguồn điện, hệ thống làm mát và đường mạng riêng. Các AZ cách nhau đủ xa để một sự cố (cháy, lụt, mất điện) chỉ ảnh hưởng một AZ, nhưng đủ gần để nối với nhau bằng cáp quang riêng có độ trễ vài mili giây. Singapore có 3 AZ, tên là `ap-southeast-1a`, `ap-southeast-1b`, `ap-southeast-1c`.

Vì sao điều này quan trọng với backend developer? Vì **một AZ có thể sập**, và chuyện này đã xảy ra nhiều lần trong lịch sử AWS. Nếu API của bạn chỉ chạy trên một máy ở một AZ, AZ đó sập thì API sập theo. Nếu chạy hai máy ở hai AZ, đặt một load balancer phía trước, thì một AZ sập API vẫn sống. Quy tắc này lặp lại trong gần như mọi bài của series: **chạy ở ít nhất 2 AZ**.

**Edge location** là những điểm nhỏ đặt gần người dùng hơn, tại hàng trăm thành phố trên thế giới, kể cả ở Việt Nam. Bạn không chạy máy chủ ở đây. Chúng phục vụ CloudFront (cache file tĩnh gần người dùng) và Route 53 (trả lời DNS). Bài 26 sẽ dùng tới.

**Chọn Region nào?** Có bốn yếu tố, và đề SAA hỏi đúng bốn yếu tố này:

1. **Quy định pháp lý về dữ liệu**: luật hoặc hợp đồng bắt buộc dữ liệu phải nằm ở một nước nào đó. Yếu tố này đứng trên mọi yếu tố khác.
2. **Gần người dùng**: người dùng ở Việt Nam thì Singapore cho độ trễ thấp.
3. **Service có sẵn không**: service mới thường ra ở `us-east-1` trước, vài Region nhỏ chưa có đủ service.
4. **Giá**: cùng một loại máy, giá mỗi Region khác nhau.

Series này dùng **`ap-southeast-1` (Singapore)** cho mọi lab.

Một số service là **global** (toàn cầu), không thuộc Region nào: IAM (quản lý quyền), Route 53 (DNS), CloudFront (CDN). Trên console, khi mở các service này, ô chọn Region sẽ hiện chữ "Global". Còn lại, hầu hết service đều là **regional**: thuộc về một Region cụ thể.

#### 4. AWS tính tiền thế nào

AWS tính tiền theo kiểu **dùng bao nhiêu trả bấy nhiêu** (pay-as-you-go), không có phí cố định hằng tháng. Hầu hết hoá đơn đến từ ba nguồn:

| Nguồn | Ví dụ | Cách tính thường gặp |
|---|---|---|
| **Compute** (tính toán) | Máy EC2, task Fargate, Lambda | Theo giây hoặc giờ máy chạy; Lambda theo số lần gọi và thời gian chạy |
| **Storage** (lưu trữ) | File trên S3, ổ đĩa EBS, database | Theo GB mỗi tháng |
| **Data transfer** (truyền dữ liệu) | Người dùng tải file về | Dữ liệu **đi ra Internet** tính tiền; dữ liệu **đi vào** AWS gần như miễn phí |

Một vài thứ hoàn toàn miễn phí: tạo VPC, subnet, Security Group, IAM user và role. Bạn sẽ tạo chúng thoải mái trong lab.

Một vài thứ âm thầm tốn tiền mà người mới hay quên:

- **Địa chỉ IPv4 công khai**: từ tháng 2/2024, AWS tính phí mỗi địa chỉ IPv4 công khai theo giờ, kể cả khi máy đang tắt mà vẫn giữ Elastic IP.
- **NAT Gateway**: tính tiền theo giờ dù không có ai dùng. Quên một cái trong tháng là mất vài chục USD.
- **Load balancer, database**: cũng tính theo giờ dù không có request nào.
- **Tài nguyên ở Region khác**: bạn tạo thử ở Tokyo rồi quên, vì console đang mở Singapore nên không thấy.

Vì vậy, mỗi bài có lab trong series đều có hai mục: **"Chi phí lab"** ở đầu bài và **"Dọn tài nguyên"** ở cuối bài. Bài 2 sẽ cài cảnh báo chi phí để bạn nhận email trước khi hoá đơn kịp lớn.

Muốn ước lượng trước khi tạo, dùng [AWS Pricing Calculator](https://calculator.aws/). Series không ghi đơn giá cụ thể vì giá thay đổi theo Region và theo thời gian. Khi cần, mình sẽ trỏ tới trang giá chính thức.

#### 5. Bốn cách làm việc với AWS

Mọi thao tác trên AWS, dù bạn bấm chuột hay gõ lệnh, cuối cùng đều là một lời gọi **API** tới AWS. Có bốn cách để gửi lời gọi đó:

| Cách | Là gì | Dùng khi |
|---|---|---|
| **Console** | Trang web `console.aws.amazon.com`, bấm chuột | Học, khám phá, xem nhanh trạng thái |
| **AWS CLI** | Lệnh `aws` trong terminal | Viết script, kiểm tra nhanh, tự động hoá việc nhỏ |
| **SDK** | Thư viện cho code, ví dụ `boto3` cho Python | Code backend gọi AWS: upload file lên S3, gửi message vào SQS |
| **IaC (Terraform)** | File mô tả hạ tầng, chạy lệnh để tạo đúng như mô tả | Hạ tầng thật của dự án: lặp lại được, review được, xoá sạch được |

Mỗi lab trong series làm **cùng một việc bằng ba cách**: console (có ảnh chụp từng bước), CLI, và Terraform. Lý do:

- **Console** giúp bạn **thấy** mọi tham số. Mỗi ô trên màn hình là một tham số, và series sẽ giải thích từng ô.
- **CLI** giúp bạn hiểu console thực ra đang gọi API gì, và giúp bạn kiểm tra nhanh.
- **Terraform** là cách bạn sẽ làm ở công ty. Không ai tạo hạ tầng production bằng cách bấm chuột, vì không ai nhớ được mình đã bấm những gì.

Phần CLI và Terraform được gập lại trong các khối "bấm để mở", để bài không quá dài. Lần đầu học, bạn nên làm theo console trước, rồi mở phần CLI và Terraform ra đọc.

#### 6. Kiến trúc đích: todo app ở cuối series

Series dùng một ứng dụng xuyên suốt: **todo app** gồm một **API viết bằng Python** và một **frontend tĩnh** (HTML + JavaScript). Bài 4 sẽ chạy nó trên máy bạn. Sau đó, từng bài đưa một phần của nó lên AWS. Đến cuối series, nó sẽ trông như thế này:

![Kiến trúc đích: người dùng hỏi DNS ở Route 53, vào CloudFront; CloudFront lấy frontend từ S3 và chuyển /api/* tới ALB trong VPC; ALB chia request cho các task ECS Fargate ở 2 AZ; API dùng RDS PostgreSQL Multi-AZ, ElastiCache, S3 cho file đính kèm, SQS và Lambda cho việc nền; GitHub Actions build image vào ECR rồi deploy lên ECS]({{ site.baseurl }}/assets/images/post_224/kien-truc-dich.svg)

Đọc hình theo đường đi của một request:

1. Người dùng gõ `example.com`. Trình duyệt hỏi **Route 53** địa chỉ IP của domain này.
2. Request đi tới **CloudFront**, một CDN có điểm đặt gần người dùng.
3. Nếu là file frontend (`/`, `/app.js`), CloudFront lấy từ **S3** và cache lại.
4. Nếu là API (`/api/...`), CloudFront chuyển tới **ALB** nằm trong **VPC**, mạng riêng của bạn.
5. ALB chia request cho các **task ECS Fargate** đang chạy todo API ở **hai AZ**.
6. API đọc ghi dữ liệu ở **RDS PostgreSQL** (có bản dự phòng ở AZ thứ hai), cache ở **ElastiCache**, lưu file đính kèm ở **S3**, đẩy việc chạy nền (gửi email) vào **SQS** để **Lambda** xử lý.
7. Mật khẩu database nằm ở **Secrets Manager**, log và cảnh báo ở **CloudWatch**.
8. Mỗi lần bạn push code, **GitHub Actions** build Docker image, đẩy lên **ECR**, rồi deploy bản mới lên ECS.

Trông nhiều, nhưng mỗi ô chỉ là một bài. Ta sẽ không dựng tất cả cùng lúc. Lộ trình đi từ đơn giản đến phức tạp:

| Giai đoạn | Todo app chạy thế nào | Phần |
|---|---|---|
| 1 | Một máy EC2, gọi bằng IP | Phần 1–3 |
| 2 | Nhiều máy EC2 sau ALB, có domain và HTTPS | Phần 4 |
| 3 | Frontend lên S3 + CloudFront, file đính kèm lên S3 | Phần 5 |
| 4 | Dữ liệu chuyển từ file JSON sang RDS, thêm cache | Phần 6–7 |
| 5 | Bỏ EC2, chạy container trên ECS Fargate | Phần 8 |
| 6 | Việc chạy nền bằng SQS + Lambda, thử API Gateway | Phần 9 |
| 7 | Log, cảnh báo, deploy tự động, toàn bộ bằng Terraform | Phần 10–11 |

#### 7. Chứng chỉ SAA-C03 và series này liên quan thế nào

**AWS Certified Solutions Architect – Associate**, mã đề **SAA-C03**, là chứng chỉ AWS được nhà tuyển dụng nhắc đến nhiều nhất. Tên có chữ "Architect" (kiến trúc sư), nhưng nội dung chính là: **cho một tình huống, chọn service và cấu hình phù hợp**. Đó cũng là việc một backend developer làm khi đưa sản phẩm lên AWS.

Thông tin đề thi:

| Mục | Chi tiết |
|---|---|
| Số câu | 65 câu (50 câu tính điểm, 15 câu AWS thử nghiệm không tính điểm, bạn không biết câu nào) |
| Thời gian | 130 phút |
| Dạng câu | Chọn 1 đáp án, hoặc chọn 2–3 đáp án đúng |
| Điểm đạt | 720 trên thang 100–1000 |
| Lệ phí | 150 USD |
| Hiệu lực | 3 năm |

Đề chia làm 4 **domain** (nhóm chủ đề):

| Domain | Tỷ trọng | Hỏi về | Phần trong series |
|---|---|---|---|
| D1. Thiết kế kiến trúc **an toàn** | 30% | IAM, mạng riêng, mã hoá, bảo vệ dữ liệu | 1, 2, 7 |
| D2. Thiết kế kiến trúc **chịu lỗi tốt** | 26% | Nhiều AZ, load balancer, auto scaling, hàng đợi, sao lưu | 3, 4, 6, 9, 11 |
| D3. Thiết kế kiến trúc **hiệu năng cao** | 24% | Chọn loại máy, cache, CDN, database phù hợp | 3, 5, 6, 8 |
| D4. Thiết kế kiến trúc **tối ưu chi phí** | 20% | Cách mua máy, storage class, chọn service rẻ hơn | 0, 3, 5, 10 |

Câu hỏi SAA gần như luôn là một **tình huống**, ví dụ: "Một công ty có API chạy trên một máy EC2. Khi máy đó lỗi, API ngừng hoạt động. Cách nào tăng tính sẵn sàng với **ít công vận hành nhất**?". Các cụm từ như "ít công vận hành nhất" (*least operational overhead*), "tiết kiệm chi phí nhất" (*most cost-effective*) quyết định đáp án. Mỗi bài trong series có mục **Góc ôn thi** để chỉ ra các cụm từ này, và 5 câu hỏi tình huống ở cuối bài.

Bạn không cần thi để đọc series. Nhưng nếu muốn thi, hãy đọc hết các bài, làm hết lab, rồi dành 2–3 tuần cho hai bài ôn thi cuối series (Bài 53–54) và một bộ đề luyện tập.

#### 8. Cách đọc series

**Bạn cần biết trước**: dùng terminal cơ bản, HTTP (GET, POST, status code), chạy được một app Python, Docker ở mức `docker build` và `docker run`. Nếu chưa vững Linux, mạng, DNS, HTTPS, hãy đọc series [DevOps từ số 0]({{ site.baseurl }}/devops-nen-tang/) trước. Series này dùng lại todo app từ đó.

**Mỗi bài có lab đều theo cùng một khung:**

1. **Vấn đề**: việc gì cần làm, vì sao cần service này.
2. **Khái niệm và sơ đồ**: hiểu trước khi bấm.
3. **Lab bằng console**: ảnh chụp từng màn hình, kèm **bảng giải thích từng tham số**: nghĩa là gì, lab chọn gì, khi nào nên đổi.
4. **Cùng lab bằng CLI và Terraform** (gập lại, mở khi cần).
5. **Kiểm tra kết quả**.
6. **Dọn tài nguyên**.
7. **Góc ôn thi** và **5 câu hỏi tình huống** có đáp án giải thích.

**Một vài quy ước:**

- Region luôn là `ap-southeast-1`.
- Domain trong bài luôn viết là `example.com`. Khi làm lab, bạn thay bằng domain của mình.
- Mọi tài nguyên tạo trong lab gắn tag `Project=aws-lab`, để cuối buổi lọc ra và xoá cho sạch.
- Ảnh chụp đã che số tài khoản AWS và tên đăng nhập. Số tài khoản trong lệnh và output viết là `111122223333`.

#### Tóm tắt

- AWS cho thuê tài nguyên theo giây và có sẵn nhiều service được quản lý. Mỗi việc bạn từng làm trên VPS đều có một service tương ứng.
- Cùng một API có thể chạy trên EC2 (máy ảo), ECS Fargate (container) hoặc Lambda (function). Càng về sau càng ít việc vận hành, càng ít quyền kiểm soát.
- AWS lo "security **of** the cloud", bạn lo "security **in** the cloud": dữ liệu và quyền truy cập luôn là việc của bạn.
- Region là khu vực địa lý, tách biệt nhau. AZ là cụm data center độc lập trong Region. Chạy app ở ít nhất 2 AZ.
- AWS tính tiền theo compute, storage và data transfer ra ngoài. Mỗi lab đều kết thúc bằng bước dọn tài nguyên.

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "dữ liệu phải nằm trong lãnh thổ nước X" | Chọn Region theo **quy định pháp lý** trước, rồi mới xét độ trễ và giá |
| "người dùng ở khắp thế giới, cần giảm độ trễ cho file tĩnh" | Edge location, **CloudFront** |
| "chịu được sự cố của một data center" | Triển khai trên **nhiều AZ** |
| "chịu được sự cố của cả một Region" | Triển khai trên **nhiều Region** (Bài 51) |
| "ít công vận hành nhất" | Ưu tiên **managed service** và serverless: RDS thay vì tự cài DB trên EC2, Fargate/Lambda thay vì tự quản máy |
| "ai chịu trách nhiệm vá hệ điều hành của EC2?" | **Khách hàng**. Với RDS, Lambda, Fargate: AWS |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy todo API trên một máy EC2 duy nhất ở `ap-southeast-1a`. Tháng trước, AZ này gặp sự cố mất điện và API ngừng hoạt động 3 giờ. Cách nào giải quyết được vấn đề này?

- A. Chuyển máy sang `ap-southeast-1b`.
- B. Chạy ít nhất hai máy ở hai AZ khác nhau, đặt load balancer phía trước.
- C. Đổi sang loại máy EC2 lớn hơn.
- D. Chuyển máy sang Region `us-east-1`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Vấn đề là chỉ có một bản chạy ở một AZ. A và D chỉ chuyển vấn đề sang chỗ khác: AZ hoặc Region mới cũng có thể sập. C không liên quan, máy lớn hơn vẫn nằm trong AZ bị mất điện. Chạy nhiều bản ở nhiều AZ là cách chuẩn để chịu được sự cố của một AZ.
</details>

**Câu 2.** Theo Shared Responsibility Model, việc nào là trách nhiệm của khách hàng khi dùng Amazon RDS?

- A. Vá hệ điều hành của máy chạy database.
- B. Thay ổ cứng hỏng trong data center.
- C. Cấu hình ai được kết nối vào database và có mã hoá dữ liệu hay không.
- D. Cập nhật phần mềm của trình ảo hoá (hypervisor).

<details markdown="1">
<summary>Đáp án</summary>

**C.** Với managed service như RDS, AWS lo hệ điều hành (A), phần cứng (B) và lớp ảo hoá (D). Ai được truy cập và cấu hình mã hoá luôn là phần "security IN the cloud" của khách hàng.
</details>

**Câu 3.** Một công ty y tế ở Đức phải tuân thủ quy định bắt buộc dữ liệu bệnh nhân lưu trong Liên minh châu Âu. Phần lớn người dùng ở Đức, nhưng Region `us-east-1` rẻ hơn và có nhiều service hơn. Nên chọn Region nào?

- A. `us-east-1`, vì rẻ hơn.
- B. Một Region trong EU, ví dụ `eu-central-1` (Frankfurt).
- C. `ap-southeast-1`, vì có nhiều AZ.
- D. Bất kỳ Region nào, rồi bật mã hoá dữ liệu.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Quy định pháp lý về nơi lưu dữ liệu đứng trên mọi yếu tố khác. Mã hoá (D) không thay đổi nơi dữ liệu nằm. Frankfurt vừa đáp ứng quy định vừa gần người dùng.
</details>

**Câu 4.** Một developer tạo máy EC2 hôm qua, hôm nay mở console thì không thấy máy đâu, nhưng hoá đơn vẫn tăng. Nguyên nhân có khả năng nhất là gì?

- A. AWS đã tự xoá máy vì không dùng.
- B. Console đang chọn một Region khác với Region đã tạo máy.
- C. Máy đã được chuyển sang AZ khác.
- D. Máy đang ở trạng thái stopped nên bị ẩn.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Tài nguyên regional chỉ hiện trong Region đã tạo nó. AWS không tự xoá hay di chuyển máy của bạn (A, C), và máy stopped vẫn hiện trong danh sách (D). Bài 2 sẽ chỉ cách tìm tài nguyên ở mọi Region.
</details>

**Câu 5.** Một startup muốn chạy API với **ít công vận hành nhất**: không vá hệ điều hành, không quản lý máy chủ. API được đóng gói sẵn thành Docker image và chạy liên tục. Lựa chọn nào phù hợp nhất?

- A. EC2 với một AMI tự tạo.
- B. ECS trên Fargate.
- C. Cài Docker trên EC2 và chạy `docker run`.
- D. Thuê một máy EC2 Dedicated Host.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Fargate chạy container mà bạn không phải quản lý hay vá máy chủ. A, C, D đều dùng EC2, nên bạn vẫn phải lo hệ điều hành. Lambda cũng là serverless, nhưng đề nói "Docker image chạy liên tục", rất khớp với Fargate.
</details>

Bài tiếp theo bắt đầu làm việc thật: tạo tài khoản AWS an toàn, khoá tài khoản gốc, tạo user để làm việc hằng ngày và đặt cảnh báo chi phí.
