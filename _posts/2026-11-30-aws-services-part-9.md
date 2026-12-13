---
layout: post
title:  "232. AWS cho backend developer (Bài 9: VPC phần 2: cho subnet private ra ngoài bằng NAT Gateway và VPC Endpoint)."
date:   2026-11-30 09:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC, NAT Gateway, VPC Endpoint, PrivateLink, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 9
---
Bài trước kết thúc với một subnet private an toàn: không ai từ Internet gọi vào được. Nhưng máy trong đó cũng không gọi ra được đâu. Todo API chạy ở đó sẽ gặp ngay mấy việc rất bình thường mà không làm được:

- `pip install` hoặc `docker pull` khi khởi động.
- Gọi API bên ngoài: cổng thanh toán, gửi email, webhook.
- Gọi dịch vụ AWS: đọc file trên **S3**, lấy mật khẩu DB từ **Secrets Manager**, kéo image từ **ECR**, cho **Session Manager** điều khiển máy.

Dịch vụ AWS cũng nằm "ngoài VPC", trên địa chỉ IP public của AWS. Không có đường ra thì cũng không gọi được.

Bài này mở đường ra cho subnet private theo hai cách: **NAT Gateway** (ra được mọi nơi, tốn tiền theo giờ) và **VPC Endpoint** (chỉ tới dịch vụ AWS, có loại miễn phí). Bạn sẽ thấy máy private thất bại khi không có đường, rồi lần lượt mở từng đường và đo kết quả.

> **Trong bài này**
> - Bạn sẽ làm được: tạo NAT Gateway và route cho subnet private; tạo **Gateway endpoint** cho S3 và **Interface endpoint** cho SSM; giải thích máy private đi đường nào tới đâu; tính chi phí và chọn cách hợp lý cho từng môi trường; bật tắt NAT bằng một biến Terraform.
> - Lab: 60 phút. Chi phí: khoảng **0,1–0,2 USD** nếu dọn ngay. NAT Gateway tính 0,059 USD/giờ, Interface endpoint 0,013 USD/giờ mỗi AZ. Phần dọn dẹp nằm cuối bài; đừng để qua đêm.
> - Đề thi SAA-C03: D2 (bền vững), D4 (tối ưu chi phí). "NAT Gateway hay NAT instance", "truy cập S3 không qua Internet", "giảm chi phí NAT" là các dạng câu rất hay gặp.

> **Thuật ngữ trong bài**
> - **NAT Gateway**: dịch vụ đặt trong subnet public, cho máy ở subnet private **đi ra** Internet, nhưng Internet không **gọi vào** được.
> - **Elastic IP (EIP)**: địa chỉ IPv4 public cố định, thuộc tài khoản bạn tới khi bạn trả lại.
> - **VPC Endpoint**: đường riêng từ VPC tới một dịch vụ AWS, không đi qua Internet.
> - **Gateway endpoint**: loại endpoint chỉ có cho **S3 và DynamoDB**. Là một dòng route. **Miễn phí**.
> - **Interface endpoint**: loại endpoint cho hầu hết dịch vụ còn lại. Là một card mạng (**ENI**) có IP private trong subnet của bạn. Tính tiền. Công nghệ phía sau gọi là **AWS PrivateLink**.
> - **Prefix list**: một danh sách dải IP có tên, ví dụ `pl-6fa54006` là "mọi dải IP của S3 ở Singapore".

#### 1. Máy private không có đường ra: chuyện gì xảy ra

Trên VPS, máy nào cũng có IP public nên câu hỏi "ra Internet bằng đường nào" không tồn tại. Trên AWS, máy trong subnet private chỉ có IP private `10.0.10.x`, và route table của nó chỉ có một dòng:

| Destination | Target |
|---|---|
| `10.0.0.0/16` | `local` |

Thử nghiệm: một EC2 trong `todo-private-a`, gắn role có quyền `AmazonSSMManagedInstanceCore` (để Session Manager điều khiển được, Bài 6). Máy chạy bình thường, trạng thái `running`. Bây giờ hỏi SSM: "trong danh sách máy bạn đang quản lý, có máy `$I` không?"

```bash
aws ssm describe-instance-information --filters Key=InstanceIds,Values=$I \
  --query "InstanceInformationList[].{Id:InstanceId,Ping:PingStatus}"
```

Kết quả:

```
[]
```

Dấu `[]` là một **danh sách rỗng**: SSM không có máy nào khớp. Nếu SSM Agent trong máy đã đăng ký thành công, danh sách này sẽ có một phần tử gồm ID của máy và `"Ping": "Online"`. Ở đây danh sách trống, nghĩa là SSM chưa từng nghe máy này lên tiếng.

Thử gửi một lệnh tới máy đó, SSM từ chối:

```bash
aws ssm send-command --instance-ids $I --document-name AWS-RunShellScript --parameters commands="hostname"
```

```
An error occurred (InvalidInstanceId) when calling the SendCommand operation: Instances not in a valid state for account
```

SSM Agent trong máy cần gọi `https://ssm.ap-southeast-1.amazonaws.com`. Đó là một IP public của AWS. Route table không có dòng nào khớp, gói tin bị bỏ. Agent không đăng ký được, nên với SSM thì máy này "không tồn tại".

Có ba cách mở đường, mỗi cách đi một lối khác nhau:

![Sơ đồ ba đường ra cho EC2 trong subnet private 10.0.10.0/24: (1) route 0.0.0.0/0 tới NAT Gateway trong subnet public, rồi qua Internet Gateway ra Internet; (2) route prefix list pl-6fa54006 tới Gateway endpoint S3, đi thẳng tới Amazon S3; (3) HTTPS tới IP private của Interface endpoint (ENI 10.0.10.194) để tới SSM, ECR, Secrets Manager. Route table todo-private-rt có local, 0.0.0.0/0 nat, pl-6fa54006 vpce]({{ site.baseurl }}/assets/images/post_232/private-egress.svg)

#### 2. NAT Gateway: đi ra được, không ai đi vào được

##### 2.1. Cách hoạt động

NAT Gateway giống router wifi ở nhà bạn. Laptop có IP `192.168.1.10`; router đổi nó thành IP public của nhà mạng khi đi ra, và nhớ kết nối để chuyển gói trả lời về đúng laptop. Ai đó trên Internet không thể chủ động mở kết nối vào laptop.

Trên AWS:

1. EC2 private `10.0.10.202` gửi gói tin tới `pypi.org`. Route table subnet private nói `0.0.0.0/0 → nat-…`.
2. NAT Gateway (nằm trong **subnet public**, IP private `10.0.0.213`) đổi địa chỉ nguồn thành **Elastic IP** của nó.
3. Route table subnet public nói `0.0.0.0/0 → igw-…`. Gói tin ra Internet.
4. Trả lời quay về Elastic IP, NAT chuyển lại cho `10.0.10.202`.

Từ bên ngoài nhìn vào, mọi máy private đều có chung **một IP public** là Elastic IP của NAT. Điều này có ích: đối tác cần whitelist IP của bạn thì bạn đưa đúng một địa chỉ đó.

> **Lỗi hay gặp nhất:** đặt NAT Gateway vào subnet **private**. NAT cần chính nó có đường ra IGW, nên phải nằm ở subnet public. Đặt sai thì NAT vẫn "Available" nhưng không máy nào ra được Internet.

##### 2.2. Các lựa chọn của NAT Gateway

| Lựa chọn | Nghĩa là gì | Khi nào dùng |
|---|---|---|
| Connectivity type **Public** | Ra Internet, cần Elastic IP | Gần như mọi trường hợp |
| Connectivity type **Private** | Chỉ NAT sang mạng private khác (VPC khác, on-premises), không có EIP, không ra Internet | Hai mạng trùng CIDR cần nói chuyện qua Transit Gateway |
| Availability mode **Zonal** | Kiểu truyền thống: một NAT nằm trong một subnet, một AZ | Kiểu đề thi SAA hỏi, và kiểu bài này dùng |
| Availability mode **Regional** | Kiểu mới (cuối 2025): một NAT tự trải ra các AZ, tự quản lý EIP, không cần chọn subnet | Muốn đơn giản khi có nhiều AZ. Giá và giới hạn khác kiểu zonal, xem trang giá trước khi dùng |

##### 2.3. Một NAT hay một NAT mỗi AZ

Một NAT Gateway zonal nằm trong **một AZ**. Nếu AZ đó gặp sự cố, mọi subnet private trỏ vào nó đều mất đường ra, kể cả subnet ở AZ khác đang hoạt động bình thường.

| Thiết kế | Chi phí NAT/tháng (Singapore) | Khi một AZ hỏng | Hợp với |
|---|---|---|---|
| 1 NAT ở `1a`, mọi subnet private trỏ vào nó | ~43 USD | Subnet private ở `1b` cũng mất Internet | Dev, staging |
| 1 NAT **mỗi AZ**, mỗi route table private trỏ vào NAT cùng AZ | ~86 USD (2 AZ) | Chỉ AZ hỏng bị ảnh hưởng | Production |

Thiết kế production cần **một route table private cho mỗi AZ** (`private-a → nat-a`, `private-b → nat-b`). Đây là lý do wizard "VPC and more" ở Bài 8 tạo sẵn hai route table private. Gửi traffic từ `1b` sang NAT ở `1a` còn tốn thêm phí truyền dữ liệu giữa AZ.

##### 2.4. NAT Gateway và NAT instance

Trước khi có NAT Gateway (2015), người ta tự chạy một EC2 làm NAT. Đề thi vẫn hỏi để so sánh:

| | NAT Gateway | NAT instance |
|---|---|---|
| Ai quản lý | AWS | Bạn (vá OS, theo dõi, thay khi hỏng) |
| Băng thông | Tự scale tới 100 Gbps | Theo loại EC2 |
| Sẵn sàng | Dự phòng sẵn trong một AZ | Tự làm (script failover, Auto Scaling) |
| Security Group | Không gắn được | Gắn được |
| Dùng làm bastion, port forwarding | Không | Được |
| Cấu hình đặc biệt | Không | Phải tắt **Source/Destination Check** của EC2 |
| Chi phí | Theo giờ + theo GB | Giá EC2 (có thể rẻ hơn khi traffic nhỏ) |

Mẹo cho đề thi: thấy các cụm "ít công quản lý" hay "chịu tải cao" thì chọn NAT Gateway; thấy nhắc tới "source/destination check" thì câu hỏi đang nói về NAT instance.

> **IPv6** không cần NAT: mọi địa chỉ IPv6 đều public. Muốn "chỉ cho ra, không cho vào" với IPv6, dùng **Egress-only Internet Gateway** (miễn phí).

#### 3. VPC Endpoint: tới dịch vụ AWS mà không ra Internet

NAT Gateway giải quyết được hết, nhưng mọi gói tin tới S3, ECR, SSM... cũng đi qua NAT và **tính phí 0,059 USD/GB**. Một API đọc ghi S3 nhiều, hay kéo image Docker mỗi lần deploy, có thể tốn tiền NAT nhiều hơn tiền EC2. VPC Endpoint mở cho traffic tới dịch vụ AWS một lối đi riêng.

##### 3.1. Gateway endpoint (S3, DynamoDB)

- Chỉ có cho **S3** và **DynamoDB**.
- **Miễn phí**: không tính theo giờ, không tính theo GB.
- Không có IP, không có card mạng. Nó chỉ thêm vào route table một dòng `pl-xxxx → vpce-xxxx`, trong đó `pl-xxxx` là danh sách dải IP của S3 ở region đó.
- Vì prefix list cụ thể hơn `0.0.0.0/0`, traffic tới S3 **tự động** đi qua endpoint thay vì NAT. Ứng dụng không phải sửa gì.
- Chỉ dùng được **trong cùng region** và **từ bên trong VPC**. Máy on-premises (qua VPN) hay VPC khác (qua peering) không dùng ké được.

Không có lý do gì để không bật Gateway endpoint cho S3 ở mọi VPC có subnet private.

##### 3.2. Interface endpoint (PrivateLink)

- Có cho hầu hết dịch vụ: SSM, ECR, Secrets Manager, CloudWatch Logs, SQS, SNS, KMS, STS... (và cả S3).
- AWS tạo một **ENI** (card mạng) có IP private trong mỗi subnet bạn chọn. Ví dụ `10.0.10.194`.
- Bật **Private DNS** thì tên `ssm.ap-southeast-1.amazonaws.com` trong VPC trả về IP private đó. Ứng dụng và SDK không phải sửa gì.
- Có **Security Group** riêng: phải cho phép HTTPS (443) từ máy cần gọi.
- **Tính tiền**: khoảng 0,013 USD/giờ **cho mỗi AZ** của **mỗi endpoint**, cộng 0,01 USD/GB.
- Dùng được từ on-premises qua VPN/Direct Connect và từ VPC khác qua peering, vì nó chỉ là một IP private.

##### 3.3. So sánh

| | NAT Gateway | Gateway endpoint | Interface endpoint |
|---|---|---|---|
| Tới đâu | Mọi nơi trên Internet, kể cả dịch vụ AWS | Chỉ S3, DynamoDB | Một dịch vụ AWS (hoặc dịch vụ PrivateLink của đối tác) mỗi endpoint |
| Cách hoạt động | Route `0.0.0.0/0` | Route prefix list | DNS trả về IP private |
| Đặt ở đâu | Subnet public | Gắn vào route table | ENI trong subnet (thường là private) |
| Security Group | Không | Không (dùng endpoint policy) | Có |
| Giá theo giờ | ~0,059 USD | 0 | ~0,013 USD × số AZ |
| Giá theo GB | ~0,059 USD | 0 | ~0,01 USD |
| Gọi được từ on-premises, VPC khác | Không | Không | Có |

> Giá trên là ở `ap-southeast-1` lúc viết bài. Giá thay đổi theo region và thời điểm; xem trang **VPC pricing** trước khi tính cho dự án thật.

##### 3.4. Tính chi phí cho todo API

Giả sử API chạy ở 2 AZ, mỗi tháng đọc ghi S3 200 GB, kéo image và cài package 50 GB, gọi SSM/ECR/Secrets Manager/Logs.

| Phương án | Tính | Khoảng mỗi tháng |
|---|---|---|
| A. Chỉ NAT, 1 cái | 43 + 250 GB × 0,059 | ~58 USD |
| B. NAT mỗi AZ (2 cái) | 86 + 250 GB × 0,059 | ~101 USD |
| C. B + Gateway endpoint S3 | 86 + 50 GB × 0,059 | ~89 USD |
| D. Không NAT; Gateway endpoint S3 + Interface endpoint cho `ecr.api`, `ecr.dkr`, `logs`, `secretsmanager`, `ssm`, `ssmmessages` ở 2 AZ | 6 × 2 × 9,5 + GB nhỏ | ~115 USD |

Mấy điều rút ra:

- **Gateway endpoint S3 luôn có lời**, vì nó miễn phí.
- Interface endpoint **không tự động rẻ hơn NAT**. Mỗi endpoint mỗi AZ đã ~9,5 USD/tháng; sáu cái ở hai AZ đắt hơn hai NAT.
- Chọn D khi yêu cầu là **"không được có đường ra Internet"** (bảo mật, tuân thủ), không phải vì rẻ. Khi đó máy private chỉ gọi được dịch vụ AWS đã có endpoint, không gì khác.
- Dev/staging: phương án A hoặc C, và **tắt NAT khi không dùng** (phần Terraform cuối bài làm việc này bằng một biến).

##### 3.5. Endpoint policy

Gateway endpoint và hầu hết Interface endpoint có **endpoint policy**: một resource-based policy (Bài 7) gắn vào chính endpoint, giới hạn những gì đi qua nó. Mặc định cho phép tất cả:

```json
{"Version":"2008-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":"*","Resource":"*"}]}
```

Ví dụ dùng thật: chỉ cho máy trong VPC đọc ghi bucket của công ty, chặn việc chép dữ liệu sang bucket lạ:

```json
{
  "Statement": [{
    "Effect": "Allow",
    "Principal": "*",
    "Action": ["s3:GetObject", "s3:PutObject", "s3:ListBucket"],
    "Resource": ["arn:aws:s3:::todo-uploads-*", "arn:aws:s3:::todo-uploads-*/*"]
  }]
}
```

Chiều ngược lại, bucket policy có thể đòi request **phải** đi qua endpoint bằng điều kiện `aws:SourceVpce`. Bài 24 (bảo mật S3) dùng lại điều này.

#### 4. Lab bằng console

Lab dùng VPC `todo-vpc` dựng bằng Terraform ở Bài 8 và một EC2 trong `todo-private-a` (cách tạo ở phần CLI, mục 5.1).

##### 4.1. Tạo NAT Gateway

**VPC → NAT gateways → Create NAT gateway**. Console mới mặc định chọn kiểu **Regional**:

![Create NAT gateway: Name, Availability mode Regional - new (tự scale qua mọi AZ) hoặc Zonal (một AZ, theo subnet), VPC, Connectivity type Public/Private]({{ site.baseurl }}/assets/images/post_232/console-01-nat-mode.jpg)

Với Regional, bạn chọn VPC thay vì subnet, và AWS có thể tự quản lý Elastic IP:

![Regional NAT: Method of Elastic IP allocation, Automatic (AWS tự quản lý EIP và AZ) hoặc Manual (tự chỉ định EIP, cần tự mở rộng khi thêm AZ)]({{ site.baseurl }}/assets/images/post_232/console-02-nat-regional-eip.jpg)

Bài này dùng **Zonal** vì đó là mô hình phổ biến và là thứ đề thi hỏi. Chọn Zonal, form đổi sang chọn subnet:

![Zonal NAT: Subnet todo-public-a, Connectivity type Public, Elastic IP allocation ID đã chọn, nút Allocate Elastic IP, Additional settings: Primary private IPv4 address tuỳ chọn]({{ site.baseurl }}/assets/images/post_232/console-03-nat-zonal.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Name | Tag `Name` | `todo-nat-a` | Đặt theo AZ để dễ nhận ra |
| Availability mode | Zonal hay Regional (mục 2.2) | Zonal | Regional nếu muốn AWS tự lo nhiều AZ |
| Subnet | Subnet đặt NAT. **Phải là subnet public** | `todo-public-a` | Prod: tạo thêm NAT ở `todo-public-b` |
| Connectivity type | Public (ra Internet) hay Private | Public | Private cho bài toán NAT giữa mạng nội bộ |
| Elastic IP allocation ID | EIP gắn cho NAT. Bấm **Allocate Elastic IP** để xin một cái mới | EIP mới | Dùng EIP có sẵn nếu đối tác đã whitelist nó |
| Primary private IPv4 address | Ép IP private của NAT | Để trống | Hiếm khi cần |
| Tags | Tag thêm | `Project=aws-lab` | |

> Bấm **Allocate Elastic IP** làm form tải lại và mất các ô đã điền. Xin EIP trước rồi mới điền form, hoặc điền lại sau khi xin.

Bấm **Create NAT gateway**. Trạng thái **Pending** khoảng 1,5 phút rồi chuyển **Available**:

![NAT gateway todo-nat-a: State Available, Connectivity type Public, Primary public IPv4 address (đã che), Primary private IPv4 address 10.0.0.213, Subnet todo-public-a, Primary network interface ID; khung cảnh báo NAT gateway charges: tính tiền mỗi giờ kể cả khi không có traffic, hiện chưa route table nào gửi traffic qua NAT này]({{ site.baseurl }}/assets/images/post_232/console-04-nat-details.jpg)

Đọc kỹ khung xanh: AWS tính tiền **mỗi giờ NAT tồn tại**, kể cả khi không có traffic nào. Và nó nhắc luôn: chưa route table nào dùng NAT này. Tạo NAT xong mới được nửa việc.

##### 4.2. Thêm route trong subnet private

**Route tables → todo-private-rt → Edit routes → Add route**:

![Edit routes của todo-private-rt: Route 3 Destination 0.0.0.0/0, Target NAT Gateway, nat-07f752daaf8ece79a]({{ site.baseurl }}/assets/images/post_232/console-05-edit-routes-nat.jpg)

Lưu lại. Route table private giờ có ba dòng:

![Routes của todo-private-rt: pl-6fa54006 target vpce (Gateway endpoint S3) Active; 0.0.0.0/0 target nat Active; 10.0.0.0/16 local Active]({{ site.baseurl }}/assets/images/post_232/console-06-private-rt-routes.jpg)

Dòng `pl-6fa54006 → vpce-…` là Gateway endpoint S3 (mục 4.4). Gói tin tới S3 khớp dòng này (prefix cụ thể hơn), mọi thứ khác ra NAT.

##### 4.3. Thử từ máy private

SSM Agent giờ ra được Internet, máy hiện "Online" sau vài chục giây. Mở **Systems Manager → Session Manager → Start session**, chọn máy, rồi chạy:

```bash
hostname -I; ip route | head -1
curl -s -m 5 https://checkip.amazonaws.com
curl -s -o /dev/null -w 'pypi %{http_code}\n' https://pypi.org/simple/
```

![Terminal Session Manager của todo-private-test: hostname -I là 10.0.10.202; default via 10.0.10.1; checkip trả về Elastic IP của NAT (đã che); pypi 200]({{ site.baseurl }}/assets/images/post_232/console-07-session-manager-nat.jpg)

| Dòng | Ý nghĩa |
|---|---|
| `10.0.10.202` | Máy chỉ có IP private |
| `default via 10.0.10.1` | Gateway mặc định là VPC router, địa chỉ thứ hai của subnet (Bài 8). Máy không biết gì về NAT; route table của VPC lo việc đó |
| `checkip` trả về EIP của NAT | Internet thấy máy qua IP của NAT |
| `pypi 200` | Cài package được |

##### 4.4. Gateway endpoint S3

**VPC → Endpoints → Create endpoint**. Chọn loại:

![Create endpoint, Type: AWS services (Interface hoặc Gateway endpoint), PrivateLink Ready partner services, AWS Marketplace services, EC2 Instance Connect Endpoint, Resources, Service networks, Endpoint services that use NLBs and GWLBs, Tunnel]({{ site.baseurl }}/assets/images/post_232/console-08-endpoint-types.jpg)

| Type | Dùng khi |
|---|---|
| **AWS services** | Nối tới dịch vụ AWS (S3, SSM, ECR...). Dùng trong bài này |
| PrivateLink Ready partner / Marketplace | Nối tới dịch vụ SaaS của đối tác qua PrivateLink |
| EC2 Instance Connect Endpoint | SSH vào máy private mà không cần bastion |
| Endpoint services that use NLBs and GWLBs | Nối tới dịch vụ do **tài khoản khác** tự công bố bằng PrivateLink (Bài 11) |
| Resources / Service networks | Nối tới tài nguyên (ví dụ một RDS) hoặc VPC Lattice. Nâng cao |

Lọc service theo tên `com.amazonaws.ap-southeast-1.s3`:

![Danh sách service lọc theo s3: com.amazonaws.ap-southeast-1.s3 có hai dòng, một Gateway và một Interface; s3express Gateway; s3tables Interface]({{ site.baseurl }}/assets/images/post_232/console-09-endpoint-s3-services.jpg)

S3 có **cả hai loại**. Chọn dòng **Gateway** (miễn phí). Interface cho S3 chỉ cần khi gọi S3 từ on-premises hay VPC khác.

Chọn VPC `todo-vpc`, rồi chọn **route table** sẽ được thêm route:

![Route tables (3) của todo-vpc: todo-public-rt, main route table, todo-private-rt; ghi chú: khi dùng endpoint, IP nguồn từ subnet bị ảnh hưởng sẽ là IP private, kết nối đang mở tới dịch vụ có thể bị ngắt]({{ site.baseurl }}/assets/images/post_232/console-10-gateway-endpoint-rt.jpg)

Chọn `todo-private-rt`. Lưu ý dòng cảnh báo: thêm endpoint làm **đổi đường đi** của traffic tới S3 ngay lập tức, kết nối đang mở có thể bị ngắt. Làm trên production thì chọn giờ vắng.

Cuối form là endpoint policy:

![Policy: Full access (cho phép mọi user, service trong VPC dùng credential của họ truy cập mọi tài nguyên của dịch vụ; IAM policy, bucket policy vẫn phải cho phép) hoặc Custom]({{ site.baseurl }}/assets/images/post_232/console-11-endpoint-policy.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Service | Dịch vụ và loại endpoint | `…s3`, Gateway | |
| VPC | VPC dùng endpoint | `todo-vpc` | |
| Route tables | Route table được thêm dòng prefix list | `todo-private-rt` | Chọn mọi route table private, mỗi AZ một cái |
| Policy | Endpoint policy (mục 3.5) | Full access | Custom để giới hạn bucket được phép |

Full access **không** có nghĩa ai cũng đọc được mọi bucket. Request vẫn phải qua IAM policy của role và bucket policy (Bài 7). Endpoint policy chỉ là thêm một lớp lọc nữa.

##### 4.5. Interface endpoint cho SSM

Tạo tương tự, nhưng chọn service `com.amazonaws.ap-southeast-1.ssm` (loại Interface). Form có thêm:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Subnets | Mỗi subnet được chọn có một ENI. **Mỗi AZ tính tiền riêng** | `todo-private-a` (lab); cả `private-a`, `private-b` (Terraform) | Prod: mọi AZ có máy gọi dịch vụ |
| Security groups | SG gắn vào ENI | `todo-endpoints-sg`: inbound TCP 443 từ `10.0.0.0/16` | Thu hẹp nguồn về SG của app |
| Enable private DNS name | Tên dịch vụ chuẩn trỏ về IP private | Bật | Tắt nếu muốn gọi bằng tên `vpce-…` riêng |
| IP address type | IPv4, IPv6 hay dual-stack | IPv4 | Khi VPC dùng IPv6 |

Session Manager cần **ba** endpoint: `ssm`, `ssmmessages`, `ec2messages`. (SSM Agent bản mới dùng `ssmmessages` thay cho `ec2messages`, nhưng tạo đủ ba để tương thích mọi phiên bản agent.) Sau khi tạo:

![Endpoints (4): todo-s3-gateway loại Gateway; todo-ssm, todo-ssmmessages, todo-ec2messages loại Interface; tất cả Available. Chi tiết todo-ssm, tab Subnets: subnet todo-private-a, AZ apse1-az1, IPv4 address 10.0.10.194]({{ site.baseurl }}/assets/images/post_232/console-12-endpoints-list.jpg)

Endpoint `todo-ssm` có IP `10.0.10.194` trong subnet `todo-private-a`. Lát nữa bạn sẽ thấy DNS trong máy trả về đúng IP này.

##### 4.6. Xoá NAT: route thành "Blackhole"

Xoá NAT Gateway (**Actions → Delete NAT gateway**, gõ `delete`) nhưng **chưa** xoá route. Mở lại route table private:

![Routes của todo-private-rt sau khi xoá NAT: pl-6fa54006 vpce Active; 0.0.0.0/0 nat Blackhole; 10.0.0.0/16 local Active]({{ site.baseurl }}/assets/images/post_232/console-13-blackhole.jpg)

**Blackhole** nghĩa là route trỏ tới thứ không còn tồn tại; gói tin khớp dòng này bị bỏ. Gặp trạng thái này khi debug thì biết ngay: có ai đó đã xoá NAT (hoặc peering, hoặc instance) mà quên sửa route. Xoá route đó đi, và **Release Elastic IP** trong mục Elastic IPs: EIP không gắn vào đâu vẫn tính tiền.

#### 5. Làm bằng CLI

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
N=aws-todo/infra/network          # stack Terraform của Bài 8
VPC=$(terraform -chdir=$N output -raw vpc_id)
RT_PRI=$(terraform -chdir=$N output -raw private_route_table_id)
# lấy subnet theo tag Name
sid() { aws ec2 describe-subnets --filters Name=tag:Name,Values=$1 --query "Subnets[0].SubnetId" --output text; }
PUB_A=$(sid todo-public-a); PRI_A=$(sid todo-private-a)
```

##### 5.1. Máy thử trong subnet private

<details markdown="1">
<summary>CLI: role cho SSM, Security Group không mở cổng nào, EC2 trong <code>todo-private-a</code></summary>

```bash
cat > ec2-trust.json <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF
aws iam create-role --role-name todo-netlab-ec2 --assume-role-policy-document file://ec2-trust.json \
  --tags Key=Project,Value=aws-lab
aws iam attach-role-policy --role-name todo-netlab-ec2 \
  --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam attach-role-policy --role-name todo-netlab-ec2 \
  --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess
aws iam create-instance-profile --instance-profile-name todo-netlab-ec2
aws iam add-role-to-instance-profile --instance-profile-name todo-netlab-ec2 --role-name todo-netlab-ec2

SG=$(aws ec2 create-security-group --group-name todo-private-test-sg \
  --description "No inbound, all outbound" --vpc-id $VPC --query GroupId --output text)

AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)
I=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.nano \
  --subnet-id $PRI_A --security-group-ids $SG \
  --iam-instance-profile Name=todo-netlab-ec2 --metadata-options HttpTokens=required \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-private-test},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)
```
</details>

Security Group này **không mở cổng vào nào**. Mọi thao tác trên máy đi qua SSM, do agent trong máy chủ động gọi ra. Đây là cách quản lý máy private hiện đại: không SSH, không bastion, không cổng 22 (Bài 13 nói kỹ).

Một script nhỏ chạy lệnh trên máy qua SSM `send-command` và in kết quả:

<details markdown="1">
<summary><code>run.sh</code></summary>

```bash
#!/bin/bash
# ./run.sh <instance-id> 'lệnh 1' 'lệnh 2' ...
INST=$1; shift
CMDS=$(python3 -c 'import json,sys;print(json.dumps({"commands":sys.argv[1:]}))' "$@")
CID=$(aws ssm send-command --instance-ids $INST --document-name AWS-RunShellScript \
  --parameters "$CMDS" --query Command.CommandId --output text)
for k in $(seq 1 40); do
  st=$(aws ssm get-command-invocation --command-id $CID --instance-id $INST --query Status --output text 2>/dev/null)
  case $st in Success|Failed|TimedOut|Cancelled) break;; esac; sleep 3
done
aws ssm get-command-invocation --command-id $CID --instance-id $INST \
  --query '[StandardOutputContent,StandardErrorContent]' --output text
```
</details>

Lúc này máy chưa có đường ra, nên SSM không thấy nó (kết quả ở mục 1).

##### 5.2. NAT Gateway

<details markdown="1">
<summary>CLI: xin EIP, tạo NAT, thêm route</summary>

```bash
EIP=$(aws ec2 allocate-address --domain vpc \
  --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=todo-nat-eip},{Key=Project,Value=aws-lab}]" \
  --query AllocationId --output text)
NAT=$(aws ec2 create-nat-gateway --subnet-id $PUB_A --allocation-id $EIP \
  --tag-specifications "ResourceType=natgateway,Tags=[{Key=Name,Value=todo-nat-a},{Key=Project,Value=aws-lab}]" \
  --query NatGateway.NatGatewayId --output text)
aws ec2 wait nat-gateway-available --nat-gateway-ids $NAT    # 14:56:17 → 14:57:48
aws ec2 describe-nat-gateways --nat-gateway-ids $NAT \
  --query "NatGateways[0].{Id:NatGatewayId,State:State,Mode:AvailabilityMode,Type:ConnectivityType,Subnet:SubnetId,PublicIp:NatGatewayAddresses[0].PublicIp,PrivateIp:NatGatewayAddresses[0].PrivateIp}"
```

```json
{
    "Id": "nat-01e0201ea70aae8c3",
    "State": "available",
    "Mode": "zonal",
    "Type": "public",
    "Subnet": "subnet-09f1a44ab8d51536c",
    "PublicIp": "54.254.x.x",
    "PrivateIp": "10.0.0.104"
}
```

```bash
aws ec2 create-route --route-table-id $RT_PRI --destination-cidr-block 0.0.0.0/0 --nat-gateway-id $NAT
```

```json
{
    "Return": true
}
```
</details>

| Tham số | Nghĩa là gì | Ghi chú |
|---|---|---|
| `allocate-address --domain vpc` | Xin một Elastic IP | Tính 0,005 USD/giờ dù gắn hay không |
| `create-nat-gateway --subnet-id` | Subnet **public** đặt NAT | |
| `--allocation-id` | EIP cho NAT | Bỏ qua khi `--connectivity-type private` |
| `--connectivity-type` | `public` (mặc định) hoặc `private` | |
| `--availability-mode` | `zonal` (mặc định) hoặc `regional` | Thêm từ cuối 2025 |
| `wait nat-gateway-available` | Chờ tới khi dùng được | Khoảng 1–2 phút |
| `create-route --nat-gateway-id` | Route `0.0.0.0/0` của subnet private trỏ vào NAT | Dùng `--nat-gateway-id`, không phải `--gateway-id` |

Thử lại trên máy private:

```bash
./run.sh $I 'echo "== ip route"; ip route' \
  'echo "== public IP seen by Internet"; curl -s -m 5 https://checkip.amazonaws.com' \
  'echo "== pypi"; curl -s -o /dev/null -w "%{http_code}\n" -m 5 https://pypi.org/simple/' \
  'echo "== S3"; AWS_DEFAULT_REGION=ap-southeast-1 aws s3api list-buckets --query "length(Buckets)"'
```

```
== ip route
default via 10.0.10.1 dev ens5 proto dhcp src 10.0.10.202 metric 512
10.0.0.2 via 10.0.10.1 dev ens5 proto dhcp src 10.0.10.202 metric 512
10.0.10.0/24 dev ens5 proto kernel scope link src 10.0.10.202 metric 512
10.0.10.1 dev ens5 proto dhcp scope link src 10.0.10.202 metric 512
== public IP seen by Internet
54.254.x.x
== pypi
200
== S3
0
```

`10.0.0.2` là DNS của VPC (đầu dải VPC + 2), `10.0.10.1` là VPC router. Mọi thứ khác đi `default`, và VPC router chuyển nó cho NAT. `S3: 0` là số bucket trong tài khoản lab; quan trọng là lệnh **chạy được**.

##### 5.3. Gateway endpoint S3

<details markdown="1">
<summary>CLI: tạo Gateway endpoint và xem route mới</summary>

```bash
S3GW=$(aws ec2 create-vpc-endpoint --vpc-id $VPC --vpc-endpoint-type Gateway \
  --service-name com.amazonaws.ap-southeast-1.s3 --route-table-ids $RT_PRI \
  --tag-specifications "ResourceType=vpc-endpoint,Tags=[{Key=Name,Value=todo-s3-gateway},{Key=Project,Value=aws-lab}]" \
  --query VpcEndpoint.VpcEndpointId --output text)
aws ec2 describe-vpc-endpoints --vpc-endpoint-ids $S3GW \
  --query "VpcEndpoints[0].{Id:VpcEndpointId,Type:VpcEndpointType,Service:ServiceName,State:State,RouteTables:RouteTableIds,Policy:PolicyDocument}"
```

```json
{
    "Id": "vpce-0a61019bda1f76d00",
    "Type": "Gateway",
    "Service": "com.amazonaws.ap-southeast-1.s3",
    "State": "available",
    "RouteTables": [
        "rtb-05a24bd2e91503353"
    ],
    "Policy": "{\"Version\":\"2008-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":\"*\",\"Action\":\"*\",\"Resource\":\"*\"}]}"
}
```

```bash
aws ec2 describe-route-tables --route-table-ids $RT_PRI \
  --query "RouteTables[0].Routes[].{Dest:DestinationCidrBlock||DestinationPrefixListId,Target:GatewayId||NatGatewayId,State:State}" \
  --output table
```

```
-----------------------------------------------------
|                DescribeRouteTables                |
+--------------+---------+--------------------------+
|     Dest     |  State  |         Target           |
+--------------+---------+--------------------------+
|  10.0.0.0/16 |  active |  local                   |
|  0.0.0.0/0   |  active |  nat-01e0201ea70aae8c3   |
|  pl-6fa54006 |  active |  vpce-0a61019bda1f76d00  |
+--------------+---------+--------------------------+
```

Prefix list `pl-6fa54006` chứa những dải nào:

```bash
PL=$(aws ec2 describe-managed-prefix-lists \
  --filters Name=prefix-list-name,Values=com.amazonaws.ap-southeast-1.s3 \
  --query "PrefixLists[0].PrefixListId" --output text)
aws ec2 get-managed-prefix-list-entries --prefix-list-id $PL --query "Entries[].Cidr" --output text
```

```
16.12.48.0/21	16.15.48.0/22	16.15.52.0/23	3.5.146.0/23	3.5.148.0/22	52.219.124.0/22	52.219.128.0/21	52.219.164.0/22	52.219.180.0/22	52.219.184.0/21	52.219.32.0/21	52.219.40.0/22
```
</details>

Mỗi dải trong danh sách (ví dụ `/21`) cụ thể hơn `0.0.0.0/0`, nên traffic tới S3 đi qua endpoint. AWS tự cập nhật danh sách khi S3 thêm dải IP; bạn không phải làm gì.

##### 5.4. Bỏ NAT, thay bằng Interface endpoint cho SSM

Giờ thử phương án "không có đường ra Internet": xoá route và NAT, tạo ba Interface endpoint.

<details markdown="1">
<summary>CLI: xoá NAT, tạo Security Group và ba Interface endpoint</summary>

```bash
aws ec2 delete-route --route-table-id $RT_PRI --destination-cidr-block 0.0.0.0/0
aws ec2 delete-nat-gateway --nat-gateway-id $NAT
aws ec2 wait nat-gateway-deleted --nat-gateway-ids $NAT
aws ec2 release-address --allocation-id $EIP

EP_SG=$(aws ec2 create-security-group --group-name todo-endpoints-sg \
  --description "HTTPS from inside the VPC to interface endpoints" --vpc-id $VPC \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $EP_SG --protocol tcp --port 443 --cidr 10.0.0.0/16

for svc in ssm ssmmessages ec2messages; do
  aws ec2 create-vpc-endpoint --vpc-id $VPC --vpc-endpoint-type Interface \
    --service-name com.amazonaws.ap-southeast-1.$svc \
    --subnet-ids $PRI_A --security-group-ids $EP_SG --private-dns-enabled \
    --tag-specifications "ResourceType=vpc-endpoint,Tags=[{Key=Name,Value=todo-$svc},{Key=Project,Value=aws-lab}]" \
    --query "VpcEndpoint.{Id:VpcEndpointId,Service:ServiceName,State:State,PrivateDns:PrivateDnsEnabled,DnsName:DnsEntries[0].DnsName}"
done
```

```json
{
    "Id": "vpce-09ddea423e338c223",
    "Service": "com.amazonaws.ap-southeast-1.ssm",
    "State": "pending",
    "PrivateDns": true,
    "DnsName": "vpce-09ddea423e338c223-o6dblxli.ssm.ap-southeast-1.vpce.amazonaws.com"
}
```

(Hai endpoint còn lại tương tự.)
</details>

| Tham số | Nghĩa là gì | Ghi chú |
|---|---|---|
| `--vpc-endpoint-type Interface` | Loại endpoint | Mặc định là `Gateway` nếu bỏ trống |
| `--subnet-ids` | Subnet đặt ENI, tối đa một mỗi AZ | Mỗi subnet = một AZ tính tiền |
| `--security-group-ids` | SG của ENI | Phải mở 443 |
| `--private-dns-enabled` | Tên chuẩn của dịch vụ trỏ về IP private | Cần VPC bật `enableDnsSupport` và `enableDnsHostnames` |
| `DnsName` | Tên riêng của endpoint, luôn dùng được | Dùng khi tắt private DNS |

Đợi endpoint `available` khoảng 1–2 phút, SSM Agent kết nối lại qua endpoint. Kiểm tra cả ba đường:

```bash
./run.sh $I 'export AWS_DEFAULT_REGION=ap-southeast-1' \
  'echo "== DNS of ssm endpoint"; getent hosts ssm.ap-southeast-1.amazonaws.com' \
  'echo "== DNS of s3"; getent hosts s3.ap-southeast-1.amazonaws.com | head -2' \
  'echo "== Internet"; curl -sS -m 5 https://checkip.amazonaws.com 2>&1; echo "exit=$?"' \
  'echo "== S3 via gateway endpoint"; aws s3api list-buckets --query "length(Buckets)"'
```

```
== DNS of ssm endpoint
10.0.10.194     ssm.ap-southeast-1.amazonaws.com
== DNS of s3
52.219.124.98   s3.ap-southeast-1.amazonaws.com
16.15.49.245    s3.ap-southeast-1.amazonaws.com
== Internet
curl: (28) Connection timed out after 5000 milliseconds
exit=28
== S3 via gateway endpoint
0
```

Đọc kết quả:

| Dòng | Ý nghĩa |
|---|---|
| `ssm…` → `10.0.10.194` | Private DNS của Interface endpoint: tên chuẩn trả về IP private của ENI (đúng IP thấy trên console) |
| `s3…` → `52.219.124.98` | Gateway endpoint **không đổi DNS**. Vẫn là IP public của S3, nằm trong dải `52.219.124.0/22` của prefix list, nên route đưa nó vào endpoint |
| `Internet` timeout | Không còn NAT, không ra Internet được |
| `S3` chạy được | Đi qua Gateway endpoint, không cần NAT |

Lệnh `run.sh` chạy được chứng tỏ SSM hoạt động hoàn toàn qua Interface endpoint.

#### 6. Làm bằng Terraform: NAT bật tắt bằng một biến

Thêm vào stack `infra/network` của Bài 8 hai file mới. NAT và Interface endpoint tốn tiền theo giờ, nên mặc định **tắt**; Gateway endpoint S3 miễn phí nên **luôn bật**.

<details markdown="1">
<summary>Thêm vào <code>variables.tf</code></summary>

```hcl
variable "enable_nat_gateway" {
  description = "Tạo NAT Gateway cho subnet private (tính tiền theo giờ)"
  type        = bool
  default     = false
}

variable "enable_ssm_endpoints" {
  description = "Tạo Interface Endpoint cho SSM (tính tiền theo giờ, mỗi AZ)"
  type        = bool
  default     = false
}
```
</details>

<details markdown="1">
<summary><code>nat.tf</code></summary>

```hcl
# NAT Gateway một AZ (tiết kiệm cho dev). Prod: một NAT mỗi AZ.
resource "aws_eip" "nat" {
  count  = var.enable_nat_gateway ? 1 : 0
  domain = "vpc"
  tags   = { Name = "todo-nat-eip" }
}

resource "aws_nat_gateway" "main" {
  count         = var.enable_nat_gateway ? 1 : 0
  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.this["public-a"].id # NAT phải nằm ở subnet PUBLIC
  tags          = { Name = "todo-nat-a" }

  depends_on = [aws_internet_gateway.main] # NAT cần IGW để ra Internet
}

resource "aws_route" "private_nat" {
  count                  = var.enable_nat_gateway ? 1 : 0
  route_table_id         = aws_route_table.private.id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.main[0].id
}
```
</details>

<details markdown="1">
<summary><code>endpoints.tf</code></summary>

```hcl
locals {
  private_subnet_ids = [for k, s in aws_subnet.this : s.id if !var.subnets[k].public]
  ssm_services       = var.enable_ssm_endpoints ? toset(["ssm", "ssmmessages", "ec2messages"]) : toset([])
}

# ---------- Gateway endpoint cho S3: miễn phí, luôn bật ----------
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.private.id] # thêm route prefix list vào bảng này
  tags              = { Name = "todo-s3-gateway" }
}

# ---------- Interface endpoint cho SSM: tính tiền, bật khi cần ----------
resource "aws_security_group" "endpoints" {
  count       = var.enable_ssm_endpoints ? 1 : 0
  name        = "todo-endpoints-sg"
  description = "HTTPS from inside the VPC to interface endpoints"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = "todo-endpoints-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_https" {
  count             = var.enable_ssm_endpoints ? 1 : 0
  security_group_id = aws_security_group.endpoints[0].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = var.vpc_cidr
}

resource "aws_vpc_endpoint" "ssm" {
  for_each = local.ssm_services

  vpc_id              = aws_vpc.main.id
  service_name        = "com.amazonaws.${var.region}.${each.key}"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = local.private_subnet_ids # một ENI mỗi subnet (mỗi AZ)
  security_group_ids  = [aws_security_group.endpoints[0].id]
  private_dns_enabled = true # ssm.ap-southeast-1.amazonaws.com trỏ về IP private
  tags                = { Name = "todo-${each.key}" }
}
```
</details>

| Kỹ thuật | Tác dụng |
|---|---|
| `count = var.enable_nat_gateway ? 1 : 0` | Biến `false` thì resource không tồn tại. Tham chiếu bằng `aws_nat_gateway.main[0]` |
| `for_each = local.ssm_services` | Tạo một endpoint cho mỗi tên dịch vụ; tập rỗng thì không tạo gì |
| `depends_on = [aws_internet_gateway.main]` | NAT cần IGW; Terraform không tự suy ra được phụ thuộc này |
| `subnet_ids = local.private_subnet_ids` | ENI ở cả hai AZ, giống production. Gấp đôi giá so với một AZ |
| `aws_vpc_security_group_ingress_rule` | Cách viết rule SG mới của provider v5+, mỗi rule một resource (Bài 10 giải thích) |

Bật cả hai để thử:

<details markdown="1">
<summary><code>terraform plan</code> và <code>apply</code> với NAT và endpoint</summary>

```bash
terraform plan -var enable_nat_gateway=true -var enable_ssm_endpoints=true -out tfplan
```

```
  # aws_eip.nat[0] will be created
  # aws_nat_gateway.main[0] will be created
  + resource "aws_nat_gateway" "main" {
      + allocation_id                      = (known after apply)
      + availability_mode                  = (known after apply)
      + connectivity_type                  = "public"
      + subnet_id                          = "subnet-09f1a44ab8d51536c"
      ...
    }
  # aws_route.private_nat[0] will be created
  # aws_security_group.endpoints[0] will be created
  # aws_vpc_endpoint.s3 will be created
  # aws_vpc_endpoint.ssm["ec2messages"] will be created
  # aws_vpc_endpoint.ssm["ssm"] will be created
  + resource "aws_vpc_endpoint" "ssm" {
      + private_dns_enabled   = true
      + service_name          = "com.amazonaws.ap-southeast-1.ssm"
      + subnet_ids            = [
          + "subnet-01e71865df0527b83",
          + "subnet-0f284a9265b64c077",
        ]
      + vpc_endpoint_type     = "Interface"
      ...
    }
  # aws_vpc_endpoint.ssm["ssmmessages"] will be created
  # aws_vpc_security_group_ingress_rule.endpoints_https[0] will be created

Plan: 9 to add, 0 to change, 0 to destroy.
```

```bash
terraform apply tfplan
```

```
aws_nat_gateway.main[0]: Still creating... [01m50s elapsed]
aws_nat_gateway.main[0]: Creation complete after 1m54s [id=nat-04caaec47570413e4]
aws_route.private_nat[0]: Creating...
aws_route.private_nat[0]: Creation complete after 1s [id=r-rtb-05a24bd2e915033531080289494]

Apply complete! Resources: 9 added, 0 changed, 0 destroyed.

Outputs:

nat_public_ip = "54.179.x.x"
s3_endpoint_prefix_list = "pl-6fa54006"
...
```
</details>

Kiểm tra trên máy private:

```
== DNS ssm (2 AZ)
10.0.10.222
10.0.11.10
== Internet qua NAT
54.179.x.x
== S3
0
```

Tên `ssm.ap-southeast-1.amazonaws.com` giờ trả về **hai** IP, mỗi AZ một ENI. Máy ở AZ nào cũng gọi được endpoint trong AZ của mình.

Tắt NAT và endpoint khi không dùng, chỉ cần chạy lại không có biến:

<details markdown="1">
<summary><code>terraform plan</code> với giá trị mặc định</summary>

```bash
terraform plan -out tfplan && terraform apply tfplan
```

```
  # aws_eip.nat[0] will be destroyed
  # (because index [0] is out of range for count)
  # aws_nat_gateway.main[0] will be destroyed
  # (because index [0] is out of range for count)
  # aws_route.private_nat[0] will be destroyed
  # (because index [0] is out of range for count)
  # aws_security_group.endpoints[0] will be destroyed
  # (because index [0] is out of range for count)
  # aws_vpc_endpoint.ssm["ec2messages"] will be destroyed
  # (because key ["ec2messages"] is not in for_each map)
  # aws_vpc_endpoint.ssm["ssm"] will be destroyed
  # (because key ["ssm"] is not in for_each map)
  # aws_vpc_endpoint.ssm["ssmmessages"] will be destroyed
  # (because key ["ssmmessages"] is not in for_each map)
  # aws_vpc_security_group_ingress_rule.endpoints_https[0] will be destroyed
  # (because index [0] is out of range for count)

Plan: 0 to add, 0 to change, 8 to destroy.
```
</details>

Gateway endpoint S3 ở lại vì miễn phí. Các bài sau cần NAT (ví dụ máy EC2 private cần tải package ở các bài ALB và Auto Scaling, từ Bài 16) chỉ việc `-var enable_nat_gateway=true` rồi tắt khi xong.

#### 7. Kiểm tra: đường ra đã chạy đúng chưa

Vẫn ba tầng như Bài 8 (mục 7): đọc lại cấu hình, hỏi AWS, thử thật. Với NAT và endpoint, tầng 3 phải chạy **trên máy private**, vì laptop của bạn không đi qua NAT hay endpoint nào cả.

##### 7.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| NAT đã chạy | `aws ec2 describe-nat-gateways --nat-gateway-ids $NAT --query "NatGateways[0].State"` | `available` | `pending`: đợi thêm. `failed`: xem `FailureMessage`, thường do subnet hoặc EIP |
| NAT nằm ở subnet public | Cùng lệnh, `--query "NatGateways[0].SubnetId"` | ID của `todo-public-a` | Đặt nhầm subnet private: NAT không có đường tới IGW |
| Route private trỏ đúng chỗ | `aws ec2 describe-route-tables --route-table-ids $RT_PRI --query "RouteTables[0].Routes"` | `0.0.0.0/0 → nat-...` và `pl-... → vpce-...`, đều `active` | `blackhole`: NAT/endpoint đã bị xoá (mục 4.6) |
| Subnet private gắn đúng route table | `... --query "RouteTables[0].Associations[].SubnetId"` | Cả hai subnet private | Subnet thiếu sẽ dùng main route table |
| Endpoint sẵn sàng | `aws ec2 describe-vpc-endpoints --query "VpcEndpoints[].[VpcEndpointType,ServiceName,State]"` | `available` | `pending`: đợi 1–2 phút |
| Interface endpoint bật Private DNS | `... --query "VpcEndpoints[].[ServiceName,PrivateDnsEnabled]"` | `True` | `False`: máy vẫn phân giải ra IP public, gọi không được khi không có NAT |

Route table private của stack Terraform lúc này (NAT đã tắt, Gateway endpoint S3 luôn bật):

```bash
aws ec2 describe-route-tables --filters Name=tag:Name,Values=todo-private-rt \
  --query "RouteTables[0].Routes[].[DestinationCidrBlock||DestinationPrefixListId,GatewayId||NatGatewayId,State]" --output text
```

```
10.0.0.0/16	local	active
pl-6fa54006	vpce-0b157962866eb2d55	active
```

##### 7.2. Thử thật từ máy private

Chạy bằng Session Manager hoặc `run.sh` (mục 5.1). Mục 5.2 và 5.4 đã có output thật của các lệnh này:

| Kiểm tra | Lệnh trên máy private | Kết quả đúng |
|---|---|---|
| Ra Internet qua NAT | `curl -s -m 5 https://checkip.amazonaws.com` | **Elastic IP của NAT**, không phải IP nào khác. Timeout: thiếu NAT hoặc route |
| Tải được package | `curl -s -o /dev/null -w "%{http_code}\n" https://pypi.org/simple/` | `200` |
| S3 qua Gateway endpoint | `aws s3api list-buckets --query "length(Buckets)"` | Chạy được (ra một con số), kể cả khi **đã tắt NAT** |
| Private DNS của Interface endpoint | `getent hosts ssm.ap-southeast-1.amazonaws.com` | IP private `10.0.x.x` của endpoint. Ra IP public: Private DNS chưa bật, hoặc VPC chưa bật DNS hostnames/DNS support |
| Cổng 443 của endpoint mở | `curl -sS -m 5 -o /dev/null -w "%{http_code}\n" https://ssm.ap-southeast-1.amazonaws.com/` | Có mã HTTP bất kỳ. Timeout: Security Group của endpoint chưa mở 443 từ VPC |
| SSM thấy máy | Trên laptop: `aws ssm describe-instance-information --filters Key=InstanceIds,Values=$I` | Có máy đó với `"PingStatus": "Online"`. `[]`: agent chưa nói chuyện được với SSM (mục 1) |

Ở dòng "cổng 443", mã HTTP không quan trọng. Có mã nghĩa là kết nối TLS tới endpoint đã thành công; timeout mới là lỗi mạng.

`getent` có sẵn trên Amazon Linux. `dig` và `nslookup` thì không có, phải cài gói `bind-utils`. Nếu máy không ra Internet được, bạn không cài được gói đó.

##### 7.3. Kiểm tra chi phí cũng là kiểm tra cấu hình

NAT Gateway và Interface endpoint tính tiền theo giờ, kể cả khi không ai dùng. Sau mỗi lab, ba lệnh ở phần "Dọn tài nguyên" bên dưới là một phần của việc kiểm tra. Kết quả đúng là `0` NAT, `0` Elastic IP, và chỉ còn Gateway endpoint S3.

#### Dọn tài nguyên

| Tài nguyên | Cách dọn | Tốn tiền nếu quên? |
|---|---|---|
| NAT Gateway console và CLI | Delete NAT gateway / `delete-nat-gateway` | **Có**, ~1,4 USD/ngày |
| Elastic IP | Release / `release-address` | **Có**, ~0,12 USD/ngày |
| Route `0.0.0.0/0` (blackhole) | Xoá route | Không, nhưng gây nhầm |
| Interface endpoint CLI + `todo-endpoints-sg` | `delete-vpc-endpoints`, `delete-security-group` | **Có**, ~0,3 USD/ngày mỗi endpoint mỗi AZ |
| NAT, endpoint Terraform | `terraform apply` với biến mặc định | |
| EC2 `todo-private-test` + `todo-private-test-sg` | `terminate-instances`, `delete-security-group` | Có (ít) |
| Role `todo-netlab-ec2` | **Giữ** cho Bài 10 | Không |
| Stack `infra/network` + Gateway endpoint S3 | **Giữ** | Không |

Kiểm tra lần cuối:

```bash
aws ec2 describe-nat-gateways --filter Name=state,Values=pending,available --query "length(NatGateways)"
aws ec2 describe-addresses --query "length(Addresses)"
aws ec2 describe-vpc-endpoints --query "VpcEndpoints[].[VpcEndpointType,ServiceName]" --output text
```

```
0
0
Gateway	com.amazonaws.ap-southeast-1.s3
```

#### Tóm tắt

- Máy trong subnet private không gọi được cả Internet lẫn dịch vụ AWS nếu route table chỉ có `local`.
- **NAT Gateway** nằm ở **subnet public**, có Elastic IP, cho đi ra mà không cho đi vào. Route subnet private: `0.0.0.0/0 → nat`. Tính tiền theo giờ và theo GB.
- Một NAT nằm trong một AZ. Production: **một NAT mỗi AZ**, mỗi AZ một route table private.
- **Gateway endpoint** chỉ cho S3 và DynamoDB, là một route prefix list, **miễn phí**. Luôn bật.
- **Interface endpoint** là ENI có IP private, cần Security Group mở 443 và Private DNS, tính tiền mỗi AZ. Dùng khi không được có đường ra Internet, hoặc cần gọi dịch vụ AWS từ on-premises.
- Route trỏ vào thứ đã bị xoá thành **Blackhole**. EIP không dùng vẫn tính tiền.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "EC2 trong private subnet cần tải bản vá từ Internet" | NAT Gateway trong **public** subnet + route `0.0.0.0/0` |
| "NAT Gateway đã tạo nhưng EC2 vẫn không ra được Internet" | NAT đặt nhầm subnet private, thiếu route, hoặc subnet của NAT không có route tới IGW |
| "High availability cho NAT" | Một NAT Gateway **mỗi AZ**, route table riêng mỗi AZ |
| "Ít công quản lý" so với NAT instance | NAT Gateway |
| "Source/destination check" | NAT instance |
| "Truy cập S3/DynamoDB không qua Internet", "giảm chi phí NAT cho traffic tới S3" | **Gateway endpoint** |
| "Truy cập SQS, KMS, Secrets Manager... không qua Internet" | **Interface endpoint** (PrivateLink) |
| "Truy cập S3 từ on-premises qua Direct Connect/VPN một cách private" | **Interface endpoint** cho S3 (Gateway endpoint không dùng được từ ngoài VPC) |
| "Chỉ cho phép truy cập bucket từ VPC" | Bucket policy với `aws:SourceVpce` hoặc `aws:SourceVpc` |
| "IPv6, chỉ cho đi ra" | Egress-only Internet Gateway |
| "Đối tác cần whitelist một IP cố định cho traffic đi ra" | NAT Gateway với Elastic IP |

#### Câu hỏi ôn tập

**Câu 1.** Ứng dụng trên EC2 ở subnet private cần gọi API của một nhà cung cấp thanh toán trên Internet. Nhà cung cấp chỉ chấp nhận request từ IP đã đăng ký. Giải pháp nào?

- A. Gắn Elastic IP cho từng EC2.
- B. NAT Gateway có Elastic IP trong subnet public; đăng ký Elastic IP đó với nhà cung cấp.
- C. Interface endpoint tới nhà cung cấp.
- D. Gateway endpoint.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mọi request đi ra qua NAT đều mang Elastic IP của NAT. A vô nghĩa vì EC2 ở subnet private không có route tới IGW. C chỉ đúng khi nhà cung cấp có dịch vụ PrivateLink. D chỉ cho S3 và DynamoDB.
</details>

**Câu 2.** Một công ty chạy EC2 ở subnet private trong 3 AZ, dùng chung một NAT Gateway ở AZ `a`. Khi AZ `a` gặp sự cố, EC2 ở AZ `b`, `c` cũng không ra được Internet. Cách khắc phục?

- A. Thay NAT Gateway bằng NAT instance lớn hơn.
- B. Tạo NAT Gateway trong subnet public ở mỗi AZ, và route table private của mỗi AZ trỏ vào NAT cùng AZ.
- C. Thêm Elastic IP thứ hai cho NAT Gateway.
- D. Chuyển EC2 sang subnet public.

<details markdown="1">
<summary>Đáp án</summary>

**B.** NAT Gateway zonal chỉ dự phòng bên trong một AZ. Muốn chịu lỗi AZ cần một NAT mỗi AZ. A vẫn là một điểm lỗi. C không giải quyết chuyện AZ. D mở EC2 ra Internet.
</details>

**Câu 3.** Hoá đơn NAT Gateway rất cao. Phân tích cho thấy phần lớn traffic là EC2 đọc ghi Amazon S3 trong cùng region. Cách giảm chi phí ít công nhất?

- A. Tạo Gateway endpoint cho S3 và gắn vào route table của subnet private.
- B. Tạo Interface endpoint cho S3 ở mọi AZ.
- C. Chuyển S3 sang region khác.
- D. Dùng NAT instance.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Gateway endpoint miễn phí và tự đưa traffic tới S3 ra khỏi NAT
, ứng dụng không phải sửa. B cũng tránh được NAT nhưng tốn tiền theo giờ và GB. C làm tăng phí truyền dữ liệu. D tốn công quản lý.
</details>

**Câu 4.** Đội bảo mật yêu cầu subnet private **không có bất kỳ đường nào ra Internet**, nhưng EC2 trong đó vẫn phải lấy secret từ Secrets Manager. Giải pháp?

- A. NAT Gateway với Security Group chỉ cho Secrets Manager.
- B. Interface endpoint cho Secrets Manager, bật Private DNS, Security Group cho phép 443 từ EC2.
- C. Gateway endpoint cho Secrets Manager.
- D. Lưu secret trong user data của EC2.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Interface endpoint cho đi tới dịch vụ AWS qua IP private, không cần route ra Internet. A sai hai chỗ: NAT là đường ra Internet, và NAT Gateway không gắn được Security Group. C không tồn tại: Gateway endpoint chỉ có cho S3 và DynamoDB. D để lộ secret.
</details>

**Câu 5.** Sau khi một kỹ sư xoá NAT Gateway cũ, các EC2 private mất Internet dù đã có NAT Gateway mới. Route table private có dòng `0.0.0.0/0 → nat-old` với trạng thái `Blackhole`. Vì sao và sửa thế nào?

- A. NAT mới chưa có Elastic IP. Gắn EIP.
- B. Route vẫn trỏ vào NAT cũ đã xoá. Sửa route `0.0.0.0/0` sang NAT mới.
- C. Phải reboot EC2 để nhận NAT mới.
- D. Internet Gateway bị gỡ cùng NAT cũ.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Route không tự trỏ sang NAT mới. `Blackhole` nghĩa là target không còn tồn tại. C sai vì EC2 chỉ gửi gói tin tới VPC router; đổi route là có hiệu lực ngay.
</details>

Giờ máy private đã đi ra được. Bài tiếp theo nói về chiều ngược lại: **ai được phép gọi vào máy nào, cổng nào**. Đó là việc của **Security Group** và **Network ACL**, hai lớp "firewall" mà bài này mới chỉ chạm qua.
