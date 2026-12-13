---
layout: post
title:  "234. AWS cho backend developer (Bài 11: VPC phần 4: nối nhiều VPC và văn phòng, VPC Flow Logs)."
date:   2026-11-30 09:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC, VPC Peering, Transit Gateway, VPN, Direct Connect, PrivateLink, Flow Logs, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 11
---
Todo API cần gọi **dịch vụ thanh toán** của một team khác. Team đó chạy dịch vụ trong VPC riêng `payment-vpc` (`10.1.0.0/16`), không mở ra Internet. Hai VPC là hai mạng tách biệt hoàn toàn: máy trong `todo-vpc` gửi gói tin tới `10.1.10.96` thì route table không biết đi đâu.

Trên VPS, hai server ở hai nhà cung cấp muốn nói chuyện riêng thì bạn dựng WireGuard hoặc OpenVPN. Trên AWS có sẵn nhiều cách, mỗi cách cho một quy mô:

- **VPC Peering**: nối thẳng hai VPC. Đơn giản, không tốn tiền theo giờ.
- **Transit Gateway**: trạm trung tâm cho hàng chục VPC và văn phòng.
- **Site-to-Site VPN** và **Direct Connect**: nối VPC với văn phòng hoặc data center.
- **PrivateLink**: chỉ mở **một dịch vụ** cho VPC khác, không nối cả mạng.

Bài này làm thật phần VPC Peering, kể cả các lỗi hay gặp, và bật **VPC Flow Logs** để nhìn thấy từng kết nối bị `ACCEPT` hay `REJECT`. Các cách còn lại tốn tiền hoặc cần thiết bị ở văn phòng, nên bài giải thích bằng bảng để bạn chọn đúng (và trả lời đúng trong đề thi).

> **Trong bài này**
> - Bạn sẽ làm được: tạo VPC Peering giữa `todo-vpc` và `payment-vpc`, thêm route hai chiều, cho Security Group tham chiếu SG ở VPC bên kia; thấy peering thất bại khi hai VPC trùng CIDR; bật Flow Logs và đọc từng trường của một bản ghi; chọn giữa Peering, Transit Gateway, VPN, Direct Connect và PrivateLink.
> - Lab: 60 phút. Chi phí: khoảng **0,05 USD** (hai EC2 `t4g.nano` trong một giờ, một IPv4 public, vài KB Flow Logs). VPC Peering không tính tiền theo giờ.
> - Đề thi SAA-C03: D1 (bảo mật), D2 (bền vững), D4 (chi phí). Câu hỏi về kết nối hybrid và nhiều VPC xuất hiện rất thường xuyên.

> **Thuật ngữ trong bài**
> - **Requester / Accepter**: VPC gửi yêu cầu peering và VPC chấp nhận yêu cầu.
> - **`pcx-...`**: ID của một peering connection. Route trỏ tới nó để đi sang VPC bên kia.
> - **Transitive (bắc cầu)**: A nối B, B nối C thì A tới được C. **Peering không bắc cầu.**
> - **On-premises (on-prem)**: hạ tầng ở văn phòng hoặc data center của công ty, ngoài AWS.
> - **Attachment**: một thứ được gắn vào Transit Gateway (một VPC, một đường VPN...).
> - **Flow log record**: một dòng log tóm tắt một luồng gói tin (nguồn, đích, cổng, số byte, ACCEPT hay REJECT) trong một khoảng thời gian.

#### 1. Năm cách nối mạng trên AWS

##### 1.1. Bức tranh chung

![So sánh VPC Peering và Transit Gateway. Trái: bốn VPC todo, payment, report, shared nối với nhau bằng 6 peering kiểu full mesh; n VPC cần n(n-1)/2 peering, không bắc cầu, không trùng CIDR, không tính tiền theo giờ. Phải: bốn thứ gồm ba VPC và văn phòng (VPN/Direct Connect) nối vào một Transit Gateway ở giữa, n VPC cần n attachment, tính tiền mỗi attachment theo giờ và mỗi GB. Quy tắc nhanh: 2-3 VPC dùng Peering; nhiều VPC, nhiều account, có văn phòng dùng Transit Gateway; chỉ lộ một dịch vụ, kể cả trùng CIDR, dùng PrivateLink]({{ site.baseurl }}/assets/images/post_234/peering-vs-tgw.svg)

| | Nối gì với gì | Đi qua đâu | Tốc độ dựng | Chi phí chính (Singapore) | Dùng khi |
|---|---|---|---|---|---|
| **VPC Peering** | VPC ↔ VPC (cùng hoặc khác account, region) | Mạng nội bộ AWS | Vài phút | Không tính theo giờ. Data cùng AZ miễn phí, khác AZ 0,01 USD/GB mỗi chiều | Vài VPC cần nói chuyện trực tiếp |
| **Transit Gateway (TGW)** | Nhiều VPC, VPN, Direct Connect qua một hub | Mạng nội bộ AWS | Vài phút | ~0,07 USD/giờ mỗi attachment + 0,02 USD/GB | Hàng chục VPC, nhiều account, có văn phòng |
| **Site-to-Site VPN** | Văn phòng ↔ VPC (hoặc TGW) | Internet, mã hoá IPsec | Vài giờ | ~0,05 USD/giờ mỗi kết nối + data ra | Cần nối nhanh, băng thông vừa phải, làm backup cho Direct Connect |
| **Direct Connect (DX)** | Data center ↔ AWS bằng đường cáp riêng | Cáp vật lý, không qua Internet | **Vài tuần đến vài tháng** | Phí cổng theo giờ + data ra rẻ hơn Internet | Băng thông lớn, độ trễ ổn định, khối lượng dữ liệu lớn |
| **PrivateLink** | Một **dịch vụ** (sau NLB) ↔ VPC dùng nó | Interface endpoint, mạng AWS | Vài phút | ~0,013 USD/giờ mỗi AZ + 0,01 USD/GB | Cung cấp API cho VPC/account khác mà không mở cả mạng, kể cả khi trùng CIDR |

Giá chỉ để so sánh độ lớn; xem trang giá AWS trước khi quyết định.

##### 1.2. VPC Peering

Một "cây cầu" riêng giữa hai VPC. Sau khi tạo cầu, mỗi bên tự thêm route `CIDR bên kia → pcx-...`. Gói tin đi trên mạng nội bộ AWS, không cần Internet Gateway, NAT hay VPN.

Các quy tắc phải nhớ:

| Quy tắc | Nghĩa là gì |
|---|---|
| **CIDR không được trùng** | `10.0.0.0/16` không peering được với `10.0.0.0/16`, cũng không với `10.0.5.0/24`. Phần 4.1 có lỗi thật |
| **Không bắc cầu** | todo ↔ payment và payment ↔ legacy không có nghĩa todo tới được legacy. Muốn vậy phải tạo thêm peering todo ↔ legacy |
| **Không dùng nhờ cổng của bên kia** | VPC A không đi ra Internet qua Internet Gateway hay NAT của VPC B, không dùng VPN, Direct Connect hay Gateway endpoint S3 của VPC B |
| **Một cặp VPC chỉ có một peering** | |
| **Giới hạn** | Mặc định 50 peering đang hoạt động mỗi VPC, tăng được tới 125 |
| **Yêu cầu hết hạn sau 7 ngày** | Nếu bên kia không chấp nhận |
| **SG tham chiếu SG bên kia** | Được, nếu hai VPC cùng region |
| **Khác region** | Được (inter-region peering), traffic được mã hoá, tính phí truyền dữ liệu giữa region |

##### 1.3. Transit Gateway

Khi số VPC tăng, peering thành mạng nhện: 10 VPC cần 45 peering, mỗi VPC có tới 9 dòng route. Transit Gateway là router trung tâm của một region:

- Mỗi VPC, mỗi đường VPN, mỗi Direct Connect gắn vào TGW bằng một **attachment**.
- TGW **có bắc cầu**: mọi attachment nói chuyện được với nhau, trừ khi bạn chặn.
- TGW có **route table riêng** để chia nhóm, ví dụ "VPC dev không thấy VPC prod, nhưng cả hai thấy VPC shared".
- Chia sẻ TGW cho các account khác trong AWS Organizations bằng **AWS RAM** (Resource Access Manager).
- Nối hai region bằng **TGW peering**.

Bạn vẫn phải thêm route trong VPC: `10.0.0.0/8 → tgw-...`.

##### 1.4. Site-to-Site VPN

Đường hầm IPsec mã hoá chạy trên Internet, từ thiết bị ở văn phòng tới AWS.

| Thành phần | Nằm ở đâu | Vai trò |
|---|---|---|
| **Customer Gateway (CGW)** | Bản ghi trong AWS mô tả thiết bị (router, firewall) ở văn phòng: IP public, ASN nếu dùng BGP | |
| **Virtual Private Gateway (VGW)** | Gắn vào **một** VPC | Đầu cuối VPN phía AWS |
| Hoặc **Transit Gateway** | | Đầu cuối VPN cho nhiều VPC cùng lúc |
| **VPN connection** | Giữa CGW và VGW/TGW | Luôn có **2 tunnel** tới 2 thiết bị AWS khác nhau để dự phòng. Mỗi tunnel tối đa ~1,25 Gbps |

Định tuyến **static** (bạn khai báo dải IP văn phòng) hoặc **dynamic** bằng BGP. Trong route table của VPC, bật **route propagation** để route từ VGW tự xuất hiện.

Đừng nhầm với **AWS Client VPN**: dịch vụ cho từng **laptop** của nhân viên kết nối vào VPC (dựa trên OpenVPN), không phải nối cả văn phòng.

##### 1.5. Direct Connect

Một đường cáp vật lý từ data center của bạn tới một **Direct Connect location** (trung tâm dữ liệu đối tác), rồi vào mạng AWS.

| Đặc điểm | Chi tiết |
|---|---|
| Loại kết nối | **Dedicated**: cổng 1, 10, 100 Gbps riêng. **Hosted**: qua đối tác, từ 50 Mbps tới 25 Gbps |
| Thời gian dựng | Vài tuần đến vài tháng (kéo cáp, đối tác) |
| Mã hoá | **Không mã hoá mặc định**. Cần mã hoá: chạy VPN qua Direct Connect, hoặc MACsec (cổng 10/100 Gbps) |
| Virtual interface (VIF) | **Private VIF**: vào VPC (qua VGW hoặc Direct Connect Gateway). **Public VIF**: tới dịch vụ AWS public như S3. **Transit VIF**: vào Transit Gateway |
| Direct Connect Gateway | Một kết nối DX dùng được cho VPC ở nhiều region |
| Dự phòng | Hai kết nối ở **hai location khác nhau** (độ bền cao nhất), hoặc DX chính + **Site-to-Site VPN làm backup** (rẻ) |

Đề thi hay hỏi theo ba kiểu. Đề nói "cần kết nối ngay trong tuần này" thì chọn VPN, vì DX mất nhiều tuần mới kéo xong đường truyền. Đề nói "băng thông ổn định, hàng chục TB mỗi tháng" thì chọn DX. Đề nói "DX cần một đường dự phòng rẻ" thì chọn VPN làm đường dự phòng.

##### 1.6. PrivateLink

Peering, TGW, VPN nối **cả mạng**: máy bên này thấy mọi IP bên kia (trong giới hạn SG/NACL). PrivateLink chỉ mở **một dịch vụ**:

1. Bên cung cấp đặt dịch vụ sau một **Network Load Balancer**, tạo **endpoint service** (`com.amazonaws.vpce.ap-southeast-1.vpce-svc-...`), cho phép account nào được dùng.
2. Bên dùng tạo **Interface endpoint** (giống Bài 9) trỏ tới endpoint service đó. Endpoint có IP private trong subnet của bên dùng.
3. Bên dùng gọi IP/DNS của endpoint. Gói tin chỉ đi **một chiều**: bên dùng gọi được bên cung cấp, bên cung cấp không thấy mạng của bên dùng.

Vì không có route giữa hai mạng, **CIDR trùng nhau vẫn dùng được**. Đây là cách các công ty SaaS cung cấp API cho khách hàng trên AWS, và cũng là cách các Interface endpoint của dịch vụ AWS (SSM, ECR...) ở Bài 9 hoạt động.

##### 1.7. Chọn cách nào cho todo API

| Tình huống | Chọn |
|---|---|
| todo-vpc gọi payment-vpc, cùng công ty, hai VPC | **VPC Peering** |
| 15 VPC của 5 team, thêm văn phòng | **Transit Gateway** + VPN/DX gắn vào TGW |
| Team payment chỉ muốn lộ đúng cổng API, không cho thấy mạng của họ | **PrivateLink** |
| payment-vpc và todo-vpc lỡ dùng cùng `10.0.0.0/16` | **PrivateLink** (peering và TGW đều không được) |
| Văn phòng cần truy cập RDS trong VPC, cần làm ngay | **Site-to-Site VPN** |
| Lập trình viên làm việc từ xa cần vào VPC | **Client VPN** (hoặc Session Manager, Bài 13) |

#### 2. VPC Flow Logs: nhìn thấy gói tin bị chặn

Bài 10 dạy đọc lỗi `timeout` để đoán "có thứ gì đó chặn". Flow Logs cho bạn biết **chính xác**: luồng nào, tới ENI nào, cổng nào, bị `ACCEPT` hay `REJECT`.

##### 2.1. Các tham số khi tạo

![Form Create flow log: Name, Filter (Accept / Reject / All), Maximum aggregation interval (10 minutes / 1 minute), Destination (CloudWatch Logs / S3 bucket / Data Firehose cùng account / Data Firehose khác account), Destination log group, Service access (dùng role có sẵn hoặc tạo role mới), Service role, Log record format (AWS default / Custom)]({{ site.baseurl }}/assets/images/post_234/console-04-create-flowlog.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Resource** | Bật cho **VPC** (mọi ENI trong VPC), **subnet**, hoặc **một ENI**. Cũng bật được cho Transit Gateway | VPC `payment-vpc` | Chỉ cần soi một máy: bật ở ENI cho ít log |
| **Filter** | `Accept`, `Reject`, hoặc `All` | `All` | Production thường chỉ ghi `Reject` cho rẻ, bật `All` khi điều tra |
| **Maximum aggregation interval** | Gom gói tin trong tối đa bao lâu thành một bản ghi: **1 phút** hoặc **10 phút** | 1 phút | 10 phút (mặc định) ít bản ghi hơn, rẻ hơn |
| **Destination** | **CloudWatch Logs** (tìm kiếm ngay, đắt hơn), **S3** (rẻ, phân tích bằng Athena), **Data Firehose** (đẩy sang hệ thống khác) | CloudWatch Logs | Lưu lâu dài, khối lượng lớn: S3 |
| **Destination log group** | Log group trong CloudWatch. Mỗi ENI thành một log stream `eni-...-all` | `/aws-lab/vpc-flowlogs` | Đặt retention cho log group, mặc định là giữ mãi |
| **Service role** | IAM role cho dịch vụ `vpc-flow-logs.amazonaws.com` ghi vào CloudWatch Logs. Ghi vào S3 không cần role (dùng bucket policy) | `todo-flowlogs-role` | |
| **Log record format** | Mặc định 14 trường (version 2). **Custom** thêm `vpc-id`, `subnet-id`, `pkt-srcaddr`, `tcp-flags`, `flow-direction`... | Mặc định | Có NAT hay load balancer ở giữa: thêm `pkt-srcaddr`/`pkt-dstaddr` để thấy IP gốc |

Sau khi tạo, **không sửa được** cấu hình của một flow log; muốn đổi thì xoá và tạo lại.

##### 2.2. Đọc một bản ghi

Bản ghi thật trong lab (account đã che):

```
2 111122223333 eni-08d7f02d4a4ad71fd 10.0.0.158 10.1.10.96 52280 8081 6 5 300 1796720126 1796720132 REJECT OK
```

| Vị trí | Trường | Giá trị | Nghĩa là gì |
|---|---|---|---|
| 1 | `version` | `2` | Phiên bản định dạng mặc định |
| 2 | `account-id` | `111122223333` | Account sở hữu ENI |
| 3 | `interface-id` | `eni-08d7...` | ENI của máy `payment-api` |
| 4 | `srcaddr` | `10.0.0.158` | Nguồn: máy web trong `todo-vpc` |
| 5 | `dstaddr` | `10.1.10.96` | Đích: máy payment |
| 6 | `srcport` | `52280` | Cổng tạm phía client (Bài 10) |
| 7 | `dstport` | `8081` | Cổng đích |
| 8 | `protocol` | `6` | Số giao thức IANA: 6 = TCP, 17 = UDP, 1 = ICMP |
| 9 | `packets` | `5` | Số gói trong khoảng thời gian: 1 SYN và 4 lần gửi lại vì không ai trả lời |
| 10 | `bytes` | `300` | Tổng byte |
| 11, 12 | `start`, `end` | `1796720126`... | Thời điểm (Unix time, giây) đầu và cuối của khoảng gom |
| 13 | `action` | `REJECT` | **Security Group hoặc NACL đã chặn** |
| 14 | `log-status` | `OK` | `NODATA`: không có traffic; `SKIPDATA`: bỏ sót do quá tải |

`REJECT` chỉ nói "SG hoặc NACL chặn", không nói lớp nào. Nhìn thêm: SG của đích có rule cho cổng này chưa (SG là nghi phạm số một), NACL có rule cả hai chiều chưa (Bài 10).

##### 2.3. Flow Logs không ghi gì

- Nội dung gói tin. Cần bắt gói tin thì dùng **Traffic Mirroring**.
- Traffic tới DNS của VPC (Route 53 Resolver), metadata `169.254.169.254`, Amazon Time Sync, DHCP.
- Không phải thời gian thực: bản ghi xuất hiện sau vài phút.

Một công cụ khác đáng biết: **VPC Reachability Analyzer** phân tích cấu hình (route, SG, NACL, peering) giữa hai điểm và chỉ ra chỗ chặn mà không cần gửi gói tin nào. Tính tiền mỗi lần phân tích.

#### 3. Lab bằng console

Chuẩn bị (đã tạo bằng CLI ở phần 4 cho nhanh): `payment-vpc` `10.1.0.0/16` với subnet `payment-private-a` `10.1.10.0/24` và route table `payment-private-rt`; máy `payment-api` chạy server giả cổng 8080; máy `todo-web` ở `todo-public-a`.

##### 3.1. Tạo peering connection

**VPC → Peering connections → Create peering connection**:

![Form Create peering connection: Name payment-to-legacy; VPC ID (Requester) payment-vpc với CIDR 10.1.0.0/16; Account This account; Region This Region (ap-southeast-1); VPC ID (Accepter) legacy-vpc với CIDR 10.0.0.0/16]({{ site.baseurl }}/assets/images/post_234/console-06-create-peering.jpg)

Ảnh này là peering thứ hai tôi tạo trên console, từ `payment-vpc` sang `legacy-vpc` (`10.0.0.0/16`), để minh hoạ một lỗi ở phần 3.4. Peering `todo-to-payment` tạo theo đúng các bước này.

| Trường | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Name | Tag `Name` | `todo-to-payment` | |
| VPC ID (Requester) | VPC của bạn, bên gửi yêu cầu | `todo-vpc` | |
| Account | Accepter ở **This account** hay **Another account** (nhập account ID) | This account | VPC của team khác ở account khác |
| Region | **This Region** hay **Another Region** | This Region | Nối VPC ở hai region (inter-region peering) |
| VPC ID (Accepter) | VPC bên kia. Console hiện CIDR của cả hai để bạn kiểm tra trùng | `payment-vpc` | |

Sau khi bấm tạo, peering ở trạng thái **Pending acceptance**, có hạn 7 ngày:

![Peering payment-to-legacy trạng thái Pending acceptance, có nút Accept request và Reject request, hạn chấp nhận là 7 ngày sau; Accepter CIDRs còn trống]({{ site.baseurl }}/assets/images/post_234/console-07-pending-acceptance.jpg)

Bên accepter (cùng account thì là chính bạn) bấm **Actions → Accept request**:

![Hộp thoại Accept VPC peering connection request: Requester VPC payment-vpc, Accepter VPC legacy-vpc, Requester CIDRs 10.1.0.0/16, cả hai owner là This account]({{ site.baseurl }}/assets/images/post_234/console-08-accept-request.jpg)

Console nhắc ngay việc còn thiếu:

![Thông báo: peering connection đã được thiết lập. Để gửi và nhận traffic qua peering, bạn phải thêm route tới VPC bên kia trong một hoặc nhiều route table. Nút Modify my route tables now]({{ site.baseurl }}/assets/images/post_234/console-09-peering-established.jpg)

Chi tiết peering `todo-to-payment` sau khi Active:

![Chi tiết pcx-03c6c760ddec6eede todo-to-payment: Status Active, Requester VPC todo-vpc CIDR 10.0.0.0/16, Accepter VPC payment-vpc CIDR 10.1.0.0/16, cùng region Singapore]({{ site.baseurl }}/assets/images/post_234/console-01-peering-details.jpg)

##### 3.2. Thêm route hai chiều

**VPC → Route tables → `payment-private-rt` → Edit routes → Add route**. Ô Target có đủ loại "cửa" bạn đã gặp và sẽ gặp:

![Danh sách Target của route: Core Network, Egress Only Internet Gateway, Gateway Load Balancer Endpoint, Instance, Internet Gateway, local, NAT Gateway, Network Interface, Outpost Local Gateway, Peering Connection, ODB Network, Transit Gateway, Virtual Private Gateway]({{ site.baseurl }}/assets/images/post_234/console-11-route-target-types.jpg)

Chọn **Peering Connection** rồi chọn `pcx-...`:

![Edit routes payment-private-rt: Route 1 là 10.1.0.0/16 local; Route 2 là 10.0.0.0/16, Target Peering Connection pcx-03c6c760ddec6eede, Active]({{ site.baseurl }}/assets/images/post_234/console-10-edit-routes-pcx.jpg)

Làm tương tự ở phía `todo-vpc`: route table `todo-public-rt` thêm `10.1.0.0/16 → pcx-...`. Chỉ cần thêm vào route table của **subnet có máy cần gọi** (ở đây máy web nằm ở subnet public). Máy trong `todo-private-a` muốn gọi payment thì `todo-private-rt` cũng cần dòng này.

Kết quả bên payment:

![Route table payment-private-rt: 10.0.0.0/16 target pcx-03c6c760ddec... Active, Route Origin Create Route; 10.1.0.0/16 local Active]({{ site.baseurl }}/assets/images/post_234/console-02-payment-rt-routes.jpg)

Bạn có thể ghi dải hẹp hơn cả VPC, ví dụ chỉ `10.0.0.0/24` (subnet public của todo). Route hẹp giới hạn bớt phần mạng mà hai bên thấy nhau.

##### 3.3. Security Group tham chiếu SG ở VPC bên kia

`payment-api-sg` cho cổng 8080 từ `todo-web-sg`, dù `todo-web-sg` thuộc VPC khác:

![Edit inbound rules của payment-api-sg: Custom TCP, port 8080, Source type Custom, Source sg-07922ffcce4cbdc19 (todo-web-sg ở todo-vpc), Description todo web via peering]({{ site.baseurl }}/assets/images/post_234/console-03-sg-peer-source.jpg)

Cách này chỉ dùng được khi peering ở **cùng region**. Khác region thì nguồn phải là CIDR.

##### 3.4. Lỗi kinh điển: hai đích cùng một CIDR

`legacy-vpc` dùng `10.0.0.0/16`, trùng với `todo-vpc`. Peering payment ↔ legacy vẫn tạo được (vì `10.1.0.0/16` và `10.0.0.0/16` không trùng nhau). Nhưng khi thêm route `10.0.0.0/16 → pcx-` (sang legacy) vào `payment-private-rt`:

![Lỗi khi lưu route: There was an error editing routes. All changes have been reverted. Creating a route: The route identified by 10.0.0.0/16 already exists]({{ site.baseurl }}/assets/images/post_234/console-12-route-exists.jpg)

Route table không thể có hai dòng cùng đích `10.0.0.0/16`. Gói tin tới `10.0.0.5` không biết nên đi sang todo hay legacy. Kết luận: **payment-vpc không thể nói chuyện với cả hai VPC trùng CIDR**, dù mỗi peering riêng lẻ đều hợp lệ. Đây là lý do Bài 8 khuyên lên kế hoạch CIDR từ đầu, không dùng chung `10.0.0.0/16` cho mọi VPC.

##### 3.5. Bật Flow Logs và xem kết quả

**VPC → Your VPCs → `payment-vpc` → tab Flow logs → Create flow log**, điền như bảng 2.1. Sau vài phút, mở **CloudWatch → Log groups → `/aws-lab/vpc-flowlogs`** → log stream `eni-...-all`, lọc theo IP máy web `"10.0.0.158"`:

![CloudWatch Log events lọc "10.0.0.158": ba bản ghi REJECT tới cổng 8080 và 8081 lúc 08:55, sau đó các bản ghi ACCEPT tới cổng 8080 và các bản ghi trả lời từ 10.1.10.96 cổng 8080 về 10.0.0.158 lúc 08:56]({{ site.baseurl }}/assets/images/post_234/console-05-flowlog-events.jpg)

Phần 4.5 giải thích từng dòng.

#### 4. Làm bằng CLI

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
VPC_A=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
RT_PUB=$(aws ec2 describe-route-tables --filters Name=tag:Name,Values=todo-public-rt --query "RouteTables[0].RouteTableId" --output text)
```

<details markdown="1">
<summary>Tạo <code>payment-vpc</code>, subnet, route table, hai SG và hai máy thử</summary>

```bash
VPC_B=$(aws ec2 create-vpc --cidr-block 10.1.0.0/16 \
  --tag-specifications "ResourceType=vpc,Tags=[{Key=Name,Value=payment-vpc},{Key=Project,Value=aws-lab}]" \
  --query Vpc.VpcId --output text)
SUB_B=$(aws ec2 create-subnet --vpc-id $VPC_B --cidr-block 10.1.10.0/24 --availability-zone ap-southeast-1a \
  --tag-specifications "ResourceType=subnet,Tags=[{Key=Name,Value=payment-private-a},{Key=Project,Value=aws-lab}]" \
  --query Subnet.SubnetId --output text)
RT_B=$(aws ec2 create-route-table --vpc-id $VPC_B \
  --tag-specifications "ResourceType=route-table,Tags=[{Key=Name,Value=payment-private-rt},{Key=Project,Value=aws-lab}]" \
  --query RouteTable.RouteTableId --output text)
aws ec2 associate-route-table --route-table-id $RT_B --subnet-id $SUB_B

WEB_SG=$(aws ec2 create-security-group --group-name todo-web-sg --description "Web tier" --vpc-id $VPC_A \
  --query GroupId --output text)
PAY_SG=$(aws ec2 create-security-group --group-name payment-api-sg \
  --description "Payment API: 8080 from todo web" --vpc-id $VPC_B --query GroupId --output text)

AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)
WEB=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.nano --subnet-id $PUB_A \
  --security-group-ids $WEB_SG --iam-instance-profile Name=todo-netlab-ec2 \
  --metadata-options HttpTokens=required \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-web},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)
PAY=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.nano --subnet-id $SUB_B \
  --security-group-ids $PAY_SG --metadata-options HttpTokens=required \
  --user-data file://payment-userdata.sh \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=payment-api},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)
```

`payment-userdata.sh` giống Bài 10, in ra `payment-api on <hostname>` ở cổng 8080. Máy payment không có đường ra Internet nào; nó chỉ cần nhận request qua peering. `run.sh` là script chạy lệnh qua SSM của Bài 10.

```
vpc-0ac7b5cd57cfcf07d
subnet-009b855dce85fcf64
rtb-00cb2f8d014878f23
associated
```
</details>

Máy payment có IP `10.1.10.96`, máy web `10.0.0.158`. Trước khi có peering:

```bash
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8080/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

Route table của subnet public chỉ có `10.0.0.0/16 local` và `0.0.0.0/0 → igw`. Gói tin tới `10.1.10.96` khớp `0.0.0.0/0`, bị đẩy ra Internet Gateway, và biến mất vì đó là IP private.

##### 4.1. Peering với VPC trùng CIDR

```bash
VPC_L=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 \
  --tag-specifications "ResourceType=vpc,Tags=[{Key=Name,Value=legacy-vpc},{Key=Project,Value=aws-lab}]" \
  --query Vpc.VpcId --output text)
aws ec2 create-vpc-peering-connection --vpc-id $VPC_A --peer-vpc-id $VPC_L \
  --query "VpcPeeringConnection.{Id:VpcPeeringConnectionId,Status:Status}"
```

```json
{
    "Id": "pcx-0201fc346d86b507a",
    "Status": {
        "Code": "initiating-request",
        "Message": "Initiating Request to 111122223333"
    }
}
```

Lệnh không báo lỗi ngay. Vài giây sau:

```bash
aws ec2 describe-vpc-peering-connections --vpc-peering-connection-ids pcx-0201fc346d86b507a \
  --query "VpcPeeringConnections[0].Status"
```

```json
{
    "Code": "failed",
    "Message": "Failed due to incorrect VPC-ID, Account ID, overlapping CIDR range, or VPC Encryption Control posture"
}
```

Peering `failed` vẫn nằm trong danh sách một thời gian rồi AWS tự dọn, không tốn tiền. Đây là lỗi bạn sẽ gặp khi cố nối hai VPC đều tạo bằng `10.0.0.0/16` mặc định của các tutorial.

##### 4.2. Tạo và chấp nhận peering

```bash
PCX=$(aws ec2 create-vpc-peering-connection --vpc-id $VPC_A --peer-vpc-id $VPC_B \
  --tag-specifications "ResourceType=vpc-peering-connection,Tags=[{Key=Name,Value=todo-to-payment},{Key=Project,Value=aws-lab}]" \
  --query VpcPeeringConnection.VpcPeeringConnectionId --output text)
aws ec2 describe-vpc-peering-connections --vpc-peering-connection-ids $PCX \
  --query "VpcPeeringConnections[0].{Status:Status.Code,Requester:RequesterVpcInfo.CidrBlock,Accepter:AccepterVpcInfo.CidrBlock}"
```

```json
{
    "Status": "pending-acceptance",
    "Requester": "10.0.0.0/16",
    "Accepter": null
}
```

```bash
aws ec2 accept-vpc-peering-connection --vpc-peering-connection-id $PCX --query VpcPeeringConnection.Status
aws ec2 describe-vpc-peering-connections --vpc-peering-connection-ids $PCX --query "VpcPeeringConnections[0].Status"
```

```json
{
    "Code": "provisioning",
    "Message": "Provisioning"
}
{
    "Code": "active",
    "Message": "Active"
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--vpc-id` | VPC requester | `todo-vpc` | |
| `--peer-vpc-id` | VPC accepter | `payment-vpc` | |
| `--peer-owner-id` | Account của accepter | (bỏ trống = account hiện tại) | VPC ở account khác |
| `--peer-region` | Region của accepter | (bỏ trống = region hiện tại) | Inter-region peering |
| `accept-vpc-peering-connection` | Chạy bằng quyền của **account accepter**, ở **region accepter** | Cùng account nên tự chạy | Khác account: người bên kia chạy |

Peering đã Active, nhưng gọi thử vẫn timeout:

```
curl: (28) Connection timed out after 5002 milliseconds
```

##### 4.3. Route hai chiều và Security Group

```bash
aws ec2 create-route --route-table-id $RT_PUB --destination-cidr-block 10.1.0.0/16 --vpc-peering-connection-id $PCX
aws ec2 create-route --route-table-id $RT_B --destination-cidr-block 10.0.0.0/16 --vpc-peering-connection-id $PCX
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8080/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

Đường đã thông, nhưng `payment-api-sg` chưa có rule inbound nào. Mở cổng 8080 cho **SG của máy web ở VPC bên kia**:

```bash
aws ec2 authorize-security-group-ingress --group-id $PAY_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8080,ToPort=8080,UserIdGroupPairs=[{GroupId=$WEB_SG,Description=todo web via peering}]" \
  --query "SecurityGroupRules[0].{RuleId:SecurityGroupRuleId,From:FromPort,SourceSG:ReferencedGroupInfo.GroupId,SourceVpc:ReferencedGroupInfo.VpcId}"
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8080/'
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8081/'
```

```json
{
    "RuleId": "sgr-0ac0d2dd0de30d6bd",
    "From": 8080,
    "SourceSG": "sg-07922ffcce4cbdc19",
    "SourceVpc": "vpc-03bee699b4f3f2d20"
}
```

```
payment-api on ip-10-1-10-96.ap-southeast-1.compute.internal
curl: (28) Connection timed out after 5002 milliseconds
```

`SourceVpc` là `todo-vpc`: rule trỏ tới SG ở VPC khác. Cổng 8080 thông, cổng 8081 không có rule nên timeout.

Thử bỏ route chiều về, rồi thêm lại:

```bash
aws ec2 delete-route --route-table-id $RT_B --destination-cidr-block 10.0.0.0/16
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8080/'
aws ec2 create-route --route-table-id $RT_B --destination-cidr-block 10.0.0.0/16 --vpc-peering-connection-id $PCX
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8080/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
payment-api on ip-10-1-10-96.ap-southeast-1.compute.internal
```

Request đi tới nơi, nhưng gói trả lời không có đường về. **Peering luôn cần route ở cả hai phía.**

Tóm lại, để todo gọi được payment qua peering cần đủ bốn thứ:

| # | Thành phần | Nếu thiếu thì |
|---|---|---|
| 1 | Peering ở trạng thái `active` | `pending-acceptance` 7 ngày rồi hết hạn |
| 2 | Route `10.1.0.0/16 → pcx` ở route table phía todo | Gói tin đi ra Internet Gateway và mất |
| 3 | Route `10.0.0.0/16 → pcx` ở route table phía payment | Gói trả lời không có đường về |
| 4 | SG payment cho cổng 8080 từ todo (CIDR hoặc SG) | `REJECT` trong Flow Logs |

(Cộng thêm NACL hai phía nếu bạn đã đổi khỏi mặc định, Bài 10.)

##### 4.4. Bật Flow Logs

Flow Logs ghi vào CloudWatch Logs cần một IAM role mà dịch vụ `vpc-flow-logs.amazonaws.com` được phép assume (Bài 6 có giải thích trust policy):

<details markdown="1">
<summary>Tạo role, log group</summary>

`flowlogs-trust.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "vpc-flow-logs.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
```

`flowlogs-policy.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogGroups",
      "logs:DescribeLogStreams"
    ],
    "Resource": "*"
  }]
}
```

```bash
aws iam create-role --role-name todo-flowlogs-role \
  --assume-role-policy-document file://flowlogs-trust.json --query Role.Arn --output text
aws iam put-role-policy --role-name todo-flowlogs-role --policy-name write-flowlogs \
  --policy-document file://flowlogs-policy.json
aws logs create-log-group --log-group-name /aws-lab/vpc-flowlogs
aws logs put-retention-policy --log-group-name /aws-lab/vpc-flowlogs --retention-in-days 1
```

```
arn:aws:iam::111122223333:role/todo-flowlogs-role
```
</details>

```bash
aws ec2 create-flow-logs --resource-type VPC --resource-ids $VPC_B --traffic-type ALL \
  --log-destination-type cloud-watch-logs --log-group-name /aws-lab/vpc-flowlogs \
  --deliver-logs-permission-arn arn:aws:iam::111122223333:role/todo-flowlogs-role \
  --max-aggregation-interval 60
```

```json
{
    "ClientToken": "qqWw/xBfYERZTC5UV1tCCSkjxW5VB5BFb1wrY1qMeHk=",
    "FlowLogIds": [
        "fl-07c1f56e3f018bbe4"
    ],
    "Unsuccessful": []
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab |
|---|---|---|
| `--resource-type` / `--resource-ids` | `VPC`, `Subnet`, `NetworkInterface`, `TransitGateway`... và ID tương ứng | `VPC`, `payment-vpc` |
| `--traffic-type` | `ACCEPT`, `REJECT`, `ALL` | `ALL` |
| `--log-destination-type` | `cloud-watch-logs`, `s3`, `kinesis-data-firehose` | `cloud-watch-logs` |
| `--log-group-name` | Log group đích (CloudWatch) | `/aws-lab/vpc-flowlogs` |
| `--deliver-logs-permission-arn` | Role cho Flow Logs ghi log (CloudWatch) | `todo-flowlogs-role` |
| `--max-aggregation-interval` | `60` hoặc `600` giây | `60` |
| `--log-format` | Danh sách trường tuỳ chỉnh, ví dụ `'${srcaddr} ${dstaddr} ${dstport} ${action} ${tcp-flags}'` | (mặc định) |

Mẹo zsh: viết ARN có biến dạng `"arn:aws:iam::${ACCT}:role/..."` với dấu ngoặc nhọn. Viết `$ACCT:role` thì zsh hiểu `:r` là một modifier và cắt mất chữ, AWS báo `invalid format`.

##### 4.5. Đọc Flow Logs bằng CLI

Các thao tác ở phần 4.2 và 4.3 được ghi lại. Lọc theo IP máy web và cổng 8080 bằng cú pháp filter dạng cột của CloudWatch Logs:

```bash
aws logs filter-log-events --log-group-name /aws-lab/vpc-flowlogs \
  --filter-pattern '[version, account, eni, src="10.0.0.158", dst, srcport, dstport=8080, ...]' \
  --query "events[].message" --output text
```

```
2 111122223333 eni-08d7f02d4a4ad71fd 10.0.0.158 10.1.10.96 43308 8080 6 5 300 1796720107 1796720121 REJECT OK
2 111122223333 eni-08d7f02d4a4ad71fd 10.0.0.158 10.1.10.96 58730 8080 6 5 300 1796720107 1796720121 REJECT OK
2 111122223333 eni-08d7f02d4a4ad71fd 10.0.0.158 10.1.10.96 42398 8080 6 5 347 1796720160 1796720171 ACCEPT OK
2 111122223333 eni-08d7f02d4a4ad71fd 10.0.0.158 10.1.10.96 50274 8080 6 6 340 1796720160 1796720171 ACCEPT OK
2 111122223333 eni-08d7f02d4a4ad71fd 10.0.0.158 10.1.10.96 56576 8080 6 5 347 1796720160 1796720171 ACCEPT OK
```

Và các gói trả lời (đảo nguồn đích):

```
2 111122223333 eni-08d7f02d4a4ad71fd 10.1.10.96 10.0.0.158 8080 42398 6 5 514 1796720160 1796720171 ACCEPT OK
2 111122223333 eni-08d7f02d4a4ad71fd 10.1.10.96 10.0.0.158 8080 50274 6 1 60 1796720160 1796720171 ACCEPT OK
2 111122223333 eni-08d7f02d4a4ad71fd 10.1.10.96 10.0.0.158 8080 56576 6 5 514 1796720160 1796720171 ACCEPT OK
```

Đọc như một câu chuyện:

| Cổng nguồn | Lúc đó | Bản ghi | Giải thích |
|---|---|---|---|
| `43308`, `58730` | Đã có route ít nhất một chiều, SG payment chưa có rule | `REJECT`, 5 gói | Gói tin **tới được** ENI của payment (route đúng), bị **SG chặn** |
| `52280` (cổng 8081) | Có SG cho 8080, gọi 8081 | `REJECT` | Cổng không có trong SG |
| `42398`, `56576` | Đủ route và SG | `ACCEPT` vào 5 gói, `ACCEPT` ra 5 gói 514 byte | Một request HTTP hoàn chỉnh |
| `50274` | Đã **xoá route chiều về** | `ACCEPT` vào **6** gói, `ACCEPT` ra **1** gói 60 byte | SG cho qua, máy trả lời SYN-ACK, nhưng gói trả lời không có route về. Client gửi SYN lại nhiều lần rồi timeout |

Dòng cuối là bài học quan trọng: **`ACCEPT` không có nghĩa là kết nối thành công.** Flow Logs chỉ nói SG/NACL cho qua. Nếu thấy `ACCEPT` mà client vẫn timeout, nghi ngay **route** (thường là chiều về). Nếu thấy `REJECT`, nghi **SG/NACL**. Nếu **không có bản ghi nào** ở ENI đích, gói tin chưa tới được VPC đó: kiểm tra route phía nguồn và peering.

Với dữ liệu lớn hơn, dùng **CloudWatch Logs Insights**, hiểu sẵn các trường của Flow Logs:

```bash
aws logs start-query --log-group-name /aws-lab/payment-vpc-flowlogs \
  --start-time $(($(date +%s)-1800)) --end-time $(date +%s) \
  --query-string 'fields @timestamp, srcAddr, dstAddr, dstPort, action | filter dstPort in [8080, 8081] | sort @timestamp asc'
aws logs get-query-results --query-id <queryId> --output table --query 'results[*][?field!=`@ptr`].value'
```

```
--------------------------------------------------------------------------
|                             GetQueryResults                            |
+--------------------------+------------+-------------+-------+----------+
|  2026-12-08 09:11:58.000 |  10.0.0.88 |  10.1.10.21 |  8081 |  REJECT  |
|  2026-12-08 09:12:10.000 |  10.0.0.88 |  10.1.10.21 |  8080 |  ACCEPT  |
+--------------------------+------------+-------------+-------+----------+
```

Kết quả này lấy từ stack Terraform ở phần 5 (IP khác với phần CLI). `start-query` trả về `queryId`; truy vấn chạy bất đồng bộ, nên `get-query-results` có thể cần gọi lại vài lần tới khi `status` là `Complete`. Trên console, cùng câu truy vấn chạy ở **CloudWatch → Logs Insights**.

Một điều tôi gặp khi làm lab: Flow log mới tạo cần vài phút mới bắt đầu ghi. Traffic trong khoảng đó không có bản ghi nào,
 chỉ có các dòng `NODATA`. Bật Flow Logs **trước** khi cần điều tra, đừng đợi tới lúc có sự cố.

##### 4.6. Dọn phần CLI

```bash
aws ec2 delete-flow-logs --flow-log-ids fl-07c1f56e3f018bbe4
aws logs delete-log-group --log-group-name /aws-lab/vpc-flowlogs
aws ec2 terminate-instances --instance-ids $WEB $PAY
aws ec2 delete-route --route-table-id $RT_PUB --destination-cidr-block 10.1.0.0/16
aws ec2 delete-vpc-peering-connection --vpc-peering-connection-id $PCX
aws ec2 wait instance-terminated --instance-ids $WEB $PAY
aws ec2 delete-security-group --group-id $PAY_SG
aws ec2 delete-security-group --group-id $WEB_SG
aws ec2 delete-subnet --subnet-id $SUB_B
aws ec2 delete-route-table --route-table-id $RT_B
aws ec2 delete-vpc --vpc-id $VPC_B
aws ec2 delete-vpc --vpc-id $VPC_L
aws iam delete-role-policy --role-name todo-flowlogs-role --policy-name write-flowlogs
aws iam delete-role --role-name todo-flowlogs-role
```

Route `10.1.0.0/16 → pcx` phải xoá khỏi `todo-public-rt`: nếu chỉ xoá peering, route còn lại ở trạng thái `blackhole` (Bài 9).

`payment-api-sg` tham chiếu `todo-web-sg`, nên xoá `payment-api-sg` trước.

#### 5. Làm bằng Terraform

Stack riêng `infra/netlab-peering`. Nó đọc `todo-vpc` từ stack `infra/network` bằng `data`, và tự tạo `payment-vpc`, peering, route, SG, Flow Logs, hai máy thử.

<details markdown="1">
<summary><code>variables.tf</code> và <code>data.tf</code></summary>

```hcl
variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "aws_profile" {
  type    = string
  default = "admin"
}

variable "payment_cidr" {
  description = "Dải IP của payment-vpc. Không được trùng với todo-vpc (10.0.0.0/16)"
  type        = string
  default     = "10.1.0.0/16"
}
```

```hcl
# Đọc lại những thứ stack infra/network đã tạo
data "aws_vpc" "todo" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnet" "todo_public_a" {
  vpc_id = data.aws_vpc.todo.id
  tags   = { Name = "todo-public-a" }
}

data "aws_route_table" "todo_public" {
  vpc_id = data.aws_vpc.todo.id
  tags   = { Name = "todo-public-rt" }
}

data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}
```
</details>

<details markdown="1">
<summary><code>payment_vpc.tf</code></summary>

```hcl
# VPC thứ hai: dịch vụ thanh toán của một team khác
resource "aws_vpc" "payment" {
  cidr_block           = var.payment_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "payment-vpc" }
}

resource "aws_subnet" "payment_private_a" {
  vpc_id            = aws_vpc.payment.id
  cidr_block        = cidrsubnet(var.payment_cidr, 8, 10) # 10.1.10.0/24
  availability_zone = "${var.region}a"
  tags              = { Name = "payment-private-a" }
}

resource "aws_route_table" "payment_private" {
  vpc_id = aws_vpc.payment.id
  tags   = { Name = "payment-private-rt" }
}

resource "aws_route_table_association" "payment_private_a" {
  subnet_id      = aws_subnet.payment_private_a.id
  route_table_id = aws_route_table.payment_private.id
}
```
</details>

##### 5.1. Peering và route

```hcl
# Cùng account, cùng region: auto_accept = true là đủ, không cần bước accept riêng
resource "aws_vpc_peering_connection" "todo_payment" {
  vpc_id      = data.aws_vpc.todo.id # requester
  peer_vpc_id = aws_vpc.payment.id   # accepter
  auto_accept = true
  tags        = { Name = "todo-to-payment" }
}

# Peering chỉ là "cây cầu". Mỗi bên phải tự thêm route đi qua cầu.
resource "aws_route" "todo_public_to_payment" {
  route_table_id            = data.aws_route_table.todo_public.id
  destination_cidr_block    = aws_vpc.payment.cidr_block
  vpc_peering_connection_id = aws_vpc_peering_connection.todo_payment.id
}

resource "aws_route" "payment_to_todo" {
  route_table_id            = aws_route_table.payment_private.id
  destination_cidr_block    = data.aws_vpc.todo.cidr_block
  vpc_peering_connection_id = aws_vpc_peering_connection.todo_payment.id
}
```

| Thuộc tính | Nghĩa là gì | Ghi chú |
|---|---|---|
| `vpc_id` / `peer_vpc_id` | Requester / accepter | |
| `auto_accept` | Tự chấp nhận | Chỉ dùng được khi **cùng account và cùng region** |
| `peer_owner_id`, `peer_region` | Account và region của accepter | Khi khác account/region: bên kia dùng resource `aws_vpc_peering_connection_accepter` trong code của họ |
| `aws_route` ngoài `aws_route_table` | Thêm một dòng route vào route table do stack khác quản lý | Không sửa code của stack `infra/network`. Khi `destroy`, chỉ dòng này bị xoá |

`aws_route` riêng lẻ hợp với route table của stack khác. Đừng khai báo cùng route đó trong block `route {}` của `aws_route_table` ở stack kia, hai nơi sẽ tranh nhau.

##### 5.2. Security Group

```hcl
resource "aws_security_group" "web" {
  name        = "todo-web-sg"
  description = "Todo web tier"
  vpc_id      = data.aws_vpc.todo.id
  tags        = { Name = "todo-web-sg" }
}

resource "aws_vpc_security_group_egress_rule" "web_all" {
  security_group_id = aws_security_group.web.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_security_group" "payment" {
  name        = "payment-api-sg"
  description = "Payment API: 8080 from todo web"
  vpc_id      = aws_vpc.payment.id
  tags        = { Name = "payment-api-sg" }
}

# Nguồn là SG ở VPC bên kia: được phép vì hai VPC đã peering, cùng region
resource "aws_vpc_security_group_ingress_rule" "payment_from_web" {
  security_group_id            = aws_security_group.payment.id
  description                  = "todo web via peering"
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
  referenced_security_group_id = aws_security_group.web.id

  depends_on = [aws_vpc_peering_connection.todo_payment]
}
```

`depends_on` cần thiết: rule tham chiếu SG của VPC khác chỉ tạo được **sau khi** peering đã active. Terraform không tự thấy mối liên hệ này vì rule không dùng thuộc tính nào của peering.

##### 5.3. Flow Logs

```hcl
resource "aws_cloudwatch_log_group" "flowlogs" {
  name              = "/aws-lab/payment-vpc-flowlogs"
  retention_in_days = 1 # lab: giữ 1 ngày cho rẻ
}

# Role cho dịch vụ VPC Flow Logs ghi vào CloudWatch Logs
data "aws_iam_policy_document" "flowlogs_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "flowlogs_write" {
  statement {
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogGroups",
      "logs:DescribeLogStreams",
    ]
    resources = ["${aws_cloudwatch_log_group.flowlogs.arn}:*"]
  }
}

resource "aws_iam_role" "flowlogs" {
  name               = "todo-flowlogs-role"
  assume_role_policy = data.aws_iam_policy_document.flowlogs_trust.json
}

resource "aws_iam_role_policy" "flowlogs" {
  name   = "write-flowlogs"
  role   = aws_iam_role.flowlogs.id
  policy = data.aws_iam_policy_document.flowlogs_write.json
}

resource "aws_flow_log" "payment_vpc" {
  vpc_id                   = aws_vpc.payment.id
  traffic_type             = "ALL" # ACCEPT, REJECT hoặc ALL
  log_destination_type     = "cloud-watch-logs"
  log_destination          = aws_cloudwatch_log_group.flowlogs.arn
  iam_role_arn             = aws_iam_role.flowlogs.arn
  max_aggregation_interval = 60 # giây: 60 hoặc 600
  tags                     = { Name = "payment-vpc-flowlog" }
}
```

Bản Terraform chặt hơn bản CLI: policy chỉ cho ghi vào **đúng log group này** thay vì `"*"`. Log group cũng do Terraform tạo, có retention 1 ngày; nếu để Flow Logs tự tạo log group thì nó giữ log mãi mãi và Terraform không quản lý được.

<details markdown="1">
<summary><code>instances.tf</code> và <code>outputs.tf</code></summary>

```hcl
resource "aws_instance" "web" {
  ami                    = data.aws_ssm_parameter.al2023_arm.value
  instance_type          = "t4g.nano"
  subnet_id              = data.aws_subnet.todo_public_a.id
  vpc_security_group_ids = [aws_security_group.web.id]
  iam_instance_profile   = "todo-netlab-ec2" # cho SSM Run Command
  metadata_options { http_tokens = "required" }
  tags = { Name = "todo-web" }
}

resource "aws_instance" "payment" {
  ami                    = data.aws_ssm_parameter.al2023_arm.value
  instance_type          = "t4g.nano"
  subnet_id              = aws_subnet.payment_private_a.id
  vpc_security_group_ids = [aws_security_group.payment.id]
  user_data              = file("${path.module}/payment-userdata.sh")
  metadata_options { http_tokens = "required" }
  tags = { Name = "payment-api" }
}

output "peering_id" { value = aws_vpc_peering_connection.todo_payment.id }
output "peering_status" { value = aws_vpc_peering_connection.todo_payment.accept_status }
output "web_instance_id" { value = aws_instance.web.id }
output "payment_private_ip" { value = aws_instance.payment.private_ip }
output "flowlog_group" { value = aws_cloudwatch_log_group.flowlogs.name }
```
</details>

##### 5.4. Chạy và kiểm tra

```bash
cd infra/netlab-peering
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Output (rút gọn)</summary>

```
Plan: 17 to add, 0 to change, 0 to destroy.
...
Apply complete! Resources: 17 added, 0 changed, 0 destroyed.

Outputs:

flowlog_group = "/aws-lab/payment-vpc-flowlogs"
payment_private_ip = "10.1.10.21"
peering_id = "pcx-03608f773fabeecde"
peering_status = "active"
web_instance_id = "i-0b85778c99dd2e8c8"
```
</details>

```bash
./run.sh $(terraform output -raw web_instance_id) "curl -sS -m 5 http://$(terraform output -raw payment_private_ip):8080/"
aws ec2 describe-route-tables --filters Name=tag:Name,Values=todo-public-rt,payment-private-rt \
  --query "RouteTables[].Routes[?VpcPeeringConnectionId].[DestinationCidrBlock,VpcPeeringConnectionId,State]" --output text
```

```
payment-api on ip-10-1-10-21.ap-southeast-1.compute.internal
10.1.0.0/16	pcx-03608f773fabeecde	active
10.0.0.0/16	pcx-03608f773fabeecde	active
```

Một lần `apply` làm đủ bốn điều kiện ở bảng phần 4.3.

Dọn:

```bash
terraform destroy
```

```
Destroy complete! Resources: 17 destroyed.
```

Route `10.1.0.0/16` biến khỏi `todo-public-rt`, còn lại đúng hai dòng của Bài 8 (`local` và `0.0.0.0/0 → igw`). Stack `infra/network` không bị đụng tới.

#### 6. Kiểm tra: kết nối giữa hai VPC đã đúng chưa

Vẫn ba tầng như Bài 8 (mục 7). Kết nối qua peering có nhiều mảnh nằm ở **hai phía**, nên hãy kiểm tra lần lượt theo bảng bốn điều kiện ở mục 4.3. Đừng chỉ nhìn một phía rồi kết luận.

##### 6.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Peering đã chạy | `aws ec2 describe-vpc-peering-connections --vpc-peering-connection-ids $PCX --query "VpcPeeringConnections[0].Status.Code"` | `active`. `pending-acceptance`: bên kia chưa chấp nhận. `failed`: thường do CIDR trùng (mục 4.1) |
| Route ở **cả hai** route table | `aws ec2 describe-route-tables --query "RouteTables[].Routes[?VpcPeeringConnectionId].[DestinationCidrBlock,VpcPeeringConnectionId,State]"` (mục 5.4) | Hai dòng, mỗi dòng trỏ CIDR của VPC bên kia, đều `active` |
| Route trỏ đúng peering | Cùng lệnh | Cùng một `pcx-...` ở cả hai dòng. Còn peering cũ đã xoá thì route hiện `blackhole` |
| Route table có gắn với subnet của máy | `... --query "RouteTables[].Associations[].SubnetId"` | Có subnet chứa máy web và máy payment. Thêm route vào route table không gắn subnet nào thì không có tác dụng |
| SG phía nhận | `aws ec2 describe-security-group-rules --filters Name=group-id,Values=$PAY_SG --query "SecurityGroupRules[?!IsEgress].[FromPort,ReferencedGroupInfo.GroupId,ReferencedGroupInfo.VpcId]"` | Cổng 8080, nguồn là SG của web, `VpcId` là `todo-vpc` (mục 4.3) |
| Flow log đang ghi | `aws ec2 describe-flow-logs --query "FlowLogs[].[FlowLogId,FlowLogStatus,DeliverLogsStatus,DeliverLogsErrorMessage]"` | `ACTIVE`, `SUCCESS`. Có thông báo lỗi: thường do role thiếu quyền hoặc trust policy sai |

##### 6.2. Hỏi AWS: Reachability Analyzer

Reachability Analyzer (Bài 10, mục 8.2) đi được qua peering. Dùng nó khi bạn chưa có máy để thử, hoặc khi `curl` timeout mà bảng ở 6.1 trông vẫn đúng:

```bash
aws ec2 create-network-insights-path --source $WEB --destination $PAY \
  --protocol tcp --destination-port 8080
```

Các bước sau giống hệt Bài 10. Nếu không có đường, kết quả chỉ ra thành phần chặn, ví dụ route table thiếu route về hoặc SG thiếu rule. Mỗi lần phân tích khoảng 0,10 USD; lab này không chạy nó.

##### 6.3. Thử thật và đọc dấu vết

Thử từ máy web (phía todo), đúng cổng của payment:

```bash
./run.sh $WEB 'curl -sS -m 5 http://10.1.10.96:8080/'
./run.sh $WEB "timeout 3 bash -c '</dev/tcp/10.1.10.96/8080' && echo open"
```

Rồi dùng **Flow Logs** để biết gói tin dừng ở đâu. Câu truy vấn ở mục 4.5 cho kết quả kiểu này:

| Thấy gì trong Flow Logs của VPC payment | Nghĩa là gì |
|---|---|
| `ACCEPT` tới cổng 8080, `curl` vẫn timeout | Request vào được, gói trả lời bị mất. Thiếu **route chiều về** (mục 4.3), hoặc NACL chiều ra chặn cổng tạm |
| `REJECT` tới cổng 8080 | SG hoặc NACL phía payment chặn. Xem rule của `payment-api-sg` |
| Không có bản ghi nào từ `10.0.x.x` | Gói tin chưa tới VPC payment. Thiếu route ở phía todo, hoặc peering chưa `active` |
| `ACCEPT` và `curl` ra kết quả | Mọi thứ đúng |

Nhớ là Flow Logs trễ vài phút (mục 2.3). Đợi một chút rồi hãy kết luận "không có bản ghi".

#### Dọn tài nguyên

| Tài nguyên | Cách dọn | Tốn tiền nếu quên? |
|---|---|---|
| EC2 `todo-web`, `payment-api` | Terminate / `terraform destroy` | **Có**, ~0,1 USD/ngày mỗi máy, cộng IPv4 public của máy web |
| Flow log + log group | `delete-flow-logs`, `delete-log-group` | Có, theo GB log. Log group không có retention giữ log mãi |
| Route `10.1.0.0/16 → pcx` ở `todo-public-rt` | `delete-route` | Không, nhưng thành `blackhole` |
| Peering | `delete-vpc-peering-connection` | Không theo giờ |
| `payment-vpc`, `legacy-vpc`, SG, subnet, route table | Xoá theo thứ tự trong phần 4.6 | Không |
| Role `todo-flowlogs-role` | Xoá inline policy rồi xoá role | Không |
| Role `todo-netlab-ec2` | Xoá (không cần nữa sau bài này) | Không |
| Stack `infra/network` | **Giữ** cho các bài sau | Không (chỉ Gateway endpoint S3, miễn phí) |

Role `todo-netlab-ec2` dùng cho các lab mạng từ Bài 9. Xoá nó theo thứ tự: gỡ role khỏi instance profile, gỡ policy, xoá instance profile, xoá role:

```bash
aws iam remove-role-from-instance-profile --instance-profile-name todo-netlab-ec2 --role-name todo-netlab-ec2
aws iam detach-role-policy --role-name todo-netlab-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam detach-role-policy --role-name todo-netlab-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess
aws iam delete-instance-profile --instance-profile-name todo-netlab-ec2
aws iam delete-role --role-name todo-netlab-ec2
```

Kiểm tra lần cuối:

```bash
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query "length(Reservations)"
aws ec2 describe-vpc-peering-connections --filters Name=status-code,Values=active,pending-acceptance --query "length(VpcPeeringConnections)"
aws ec2 describe-flow-logs --query "length(FlowLogs)"
aws ec2 describe-vpcs --query 'Vpcs[].Tags[?Key==`Name`].Value|[]' --output text
aws ec2 describe-vpc-endpoints --query "VpcEndpoints[].[VpcEndpointType,ServiceName]" --output text
```

```
0
0
0
todo-vpc
Gateway	com.amazonaws.ap-southeast-1.s3
```

Chỉ còn `todo-vpc` (và VPC mặc định không có tag) với Gateway endpoint S3 miễn phí.

#### Tóm tắt

- **VPC Peering** nối hai VPC (cùng/khác account, cùng/khác region). Cần: peering `active`, **route ở cả hai phía**, SG/NACL cho phép. CIDR không được trùng. **Không bắc cầu**, không dùng nhờ IGW/NAT/VPN của bên kia.
- **Transit Gateway**: hub cho nhiều VPC và đường on-prem, có bắc cầu, có route table để chia nhóm. Tính tiền theo attachment và GB.
- **Site-to-Site VPN**: IPsec qua Internet, 2 tunnel, dựng nhanh. **Direct Connect**: cáp riêng, băng thông lớn, ổn định, dựng lâu, không mã hoá mặc định. VPN thường làm backup cho DX.
- **PrivateLink**: mở một dịch vụ (sau NLB) cho VPC khác qua Interface endpoint, một chiều, chạy được cả khi trùng CIDR.
- **VPC Flow Logs** ghi luồng gói tin ở cấp VPC/subnet/ENI tới CloudWatch Logs, S3 hoặc Firehose. `REJECT` = SG/NACL chặn. `ACCEPT` mà vẫn timeout = nghi route. Không ghi nội dung gói tin.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "VPC A peering B, B peering C, A không tới được C" | Peering **không bắc cầu**: thêm peering A-C, hoặc dùng Transit Gateway |
| "Hàng chục/trăm VPC, nhiều account, đơn giản hoá kết nối" | **Transit Gateway** (chia sẻ qua RAM) |
| "Hai VPC có CIDR trùng nhau cần gọi một dịch vụ" | **PrivateLink** (peering/TGW không được) |
| "Cung cấp dịch vụ cho hàng trăm VPC khách hàng, không lộ mạng" | **PrivateLink**: NLB + endpoint service |
| "Kết nối on-prem nhanh, mã hoá, qua Internet" | **Site-to-Site VPN** |
| "Băng thông ổn định, độ trễ thấp, lượng dữ liệu lớn, không qua Internet" | **Direct Connect** |
| "Direct Connect cần dự phòng, chi phí thấp" | **Site-to-Site VPN** làm backup |
| "Direct Connect, độ bền cao nhất" | Hai kết nối DX ở **hai location** khác nhau |
| "Mã hoá traffic đi qua Direct Connect" | VPN qua DX (hoặc MACsec) |
| "Một DX cho VPC ở nhiều region" | **Direct Connect Gateway** |
| "Nhân viên làm từ xa truy cập VPC" | **Client VPN** |
| "Phân tích traffic bị từ chối", "kiểm tra IP nào kết nối tới instance" | **VPC Flow Logs** |
| "Xem nội dung gói tin để phân tích/IDS" | **Traffic Mirroring** (không phải Flow Logs) |
| "Lưu Flow Logs lâu dài, chi phí thấp, truy vấn SQL" | Flow Logs ghi vào **S3**, truy vấn bằng **Athena** |

#### Câu hỏi ôn tập

**Câu 1.** Công ty có VPC A (`10.0.0.0/16`), B (`10.1.0.0/16`), C (`10.2.0.0/16`). Đã có peering A-B và B-C, route đầy đủ. EC2 ở A không kết nối được EC2 ở C. Cách sửa ít thay đổi nhất?

- A. Thêm route ở A: `10.2.0.0/16 → pcx(A-B)`.
- B. Tạo peering A-C và thêm route ở A và C.
- C. Bật DNS resolution trên peering A-B.
- D. Thêm SG ở C cho phép `10.0.0.0/16`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Peering không bắc cầu: B không chuyển tiếp gói tin từ A sang C, dù route ở A trỏ qua B (A sai). D cần nhưng chưa đủ vì không có đường. Nếu số VPC còn tăng, Transit Gateway là lựa chọn lâu dài.
</details>

**Câu 2.** Một công ty SaaS muốn cho hàng trăm khách hàng (mỗi khách một VPC, account riêng, nhiều khách dùng `10.0.0.0/16`) gọi API của mình một cách private, không cho khách thấy mạng nội bộ. Giải pháp?

- A. VPC Peering với từng khách hàng.
- B. Transit Gateway chia sẻ qua RAM.
- C. Đặt API sau Network Load Balancer, tạo VPC endpoint service (PrivateLink); khách tạo Interface endpoint.
- D. Site-to-Site VPN với từng khách hàng.

<details markdown="1">
<summary>Đáp án</summary>

**C.** PrivateLink chỉ lộ một dịch vụ, một chiều, và không quan tâm CIDR trùng. A và B không chạy được với CIDR trùng và lộ cả mạng. D phức tạp và đi qua Internet.
</details>

**Câu 3.** Công ty cần nối data center với AWS, băng thông 10 Gbps ổn định cho việc chuyển dữ liệu hằng ngày, và cần chạy được trong **tuần này** trong lúc chờ. Kế hoạch hợp lý?

- A. Chỉ dùng Direct Connect.
- B. Dựng Site-to-Site VPN ngay; đặt Direct Connect song song; khi DX xong, giữ VPN làm backup.
- C. Dùng VPC Peering tới data center.
- D. Dùng Client VPN.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Direct Connect mất vài tuần tới vài tháng. VPN dựng trong vài giờ và sau đó làm đường dự phòng rẻ. C không tồn tại: peering chỉ giữa các VPC. D cho từng người dùng, không cho cả data center.
</details>

**Câu 4.** Sau khi tạo peering và route hai chiều, ứng dụng ở VPC A vẫn timeout khi gọi VPC B cổng 5432. Flow Logs trên ENI đích ở VPC B có bản ghi `REJECT` cho cổng 5432 từ IP nguồn ở A. Nguyên nhân khả dĩ nhất?

- A. Thiếu route ở VPC B.
- B. Security Group (hoặc NACL) ở VPC B không cho cổng 5432 từ A.
- C. Peering chưa active.
- D. Thiếu Internet Gateway ở VPC B.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Có bản ghi ở ENI đích nghĩa là gói tin đã tới nơi (route phía A và peering đều đúng, loại C). `REJECT` là SG/NACL chặn. Nếu thiếu route chiều về (A), bản ghi sẽ là `ACCEPT` nhưng kết nối vẫn timeout. D không liên quan đến traffic nội bộ.
</details>

**Câu 5.** Đội bảo mật cần lưu toàn bộ VPC Flow Logs trong 1 năm với chi phí thấp nhất, và thỉnh thoảng truy vấn bằng SQL. Cấu hình nào?

- A. Flow Logs ghi vào CloudWatch Logs, giữ 1 năm.
- B. Flow Logs ghi vào S3, truy vấn bằng Amazon Athena.
- C. Traffic Mirroring sang một máy EC2, lưu trên EBS.
- D. Flow Logs ghi vào CloudWatch Logs, truy vấn bằng Logs Insights.

<details markdown="1">
<summary>Đáp án</summary>

**B.** S3 rẻ hơn nhiều so với lưu trong CloudWatch Logs, và Athena truy vấn trực tiếp trên S3 bằng SQL. A và D đắt khi lưu lâu. C thu cả nội dung gói tin, rất tốn và không cần thiết.
</details>

Phần mạng đã xong: VPC, subnet, đường ra Internet, firewall, nối nhiều mạng và quan sát traffic.
 Bài tiếp theo bắt đầu phần **compute**: tạo **EC2** cho todo API, đi qua từng tham số của màn hình Launch instance, từ AMI, instance type tới user data và IMDSv2.
