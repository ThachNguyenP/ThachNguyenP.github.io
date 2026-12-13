---
layout: post
title:  "231. AWS cho backend developer (Bài 8: VPC phần 1: CIDR, subnet, route table, Internet Gateway)."
date:   2026-11-30 09:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC, Networking, Subnet, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 8
---
Khi thuê một VPS, bạn nhận được một máy có sẵn IP public, mở cổng 22 là SSH vào được. Mạng là chuyện của nhà cung cấp. Trên AWS thì khác: trước khi có máy chủ, bạn phải có **mạng** để đặt máy vào. Mạng đó là **VPC**.

Câu hỏi bài này trả lời: **vì sao máy này vào được từ Internet, còn máy kia thì không?** Trên AWS, câu trả lời không nằm ở máy chủ mà nằm ở **route table** của subnet chứa nó. Bạn sẽ tự dựng một VPC hai AZ, đặt một máy web vào subnet public, gọi được nó từ laptop, rồi xoá đúng một dòng route và thấy nó "biến mất" khỏi Internet.

> **Trong bài này**
> - Bạn sẽ làm được: đọc và chọn **CIDR** cho VPC và subnet; tạo VPC có 2 subnet public, 2 subnet private trải trên 2 AZ; hiểu **route table** và **Internet Gateway** làm gì; giải thích chính xác "subnet public" nghĩa là gì; dựng lại tất cả bằng Terraform để dùng cho các bài sau.
> - Lab: 45–60 phút. Chi phí: gần 0. VPC, subnet, route table, Internet Gateway đều miễn phí. Phần thử nghiệm chạy một EC2 `t4g.nano` có public IPv4 trong khoảng 10 phút, hết chưa tới 0,01 USD.
> - Đề thi SAA-C03: D1 (bảo mật) và D2 (thiết kế bền vững). Câu hỏi về "subnet public/private", "vì sao EC2 không ra được Internet", "chọn CIDR không chồng nhau" gần như đề nào cũng có.

> **Thuật ngữ trong bài**
> - **VPC** (Virtual Private Cloud): một mạng riêng, tách biệt, của bạn trong một region.
> - **CIDR**: cách viết một dải IP, ví dụ `10.0.0.0/16`. Số sau dấu `/` càng lớn thì dải càng nhỏ.
> - **Subnet**: một phần của dải IP trong VPC, nằm trọn trong **một** Availability Zone.
> - **Route table**: bảng định tuyến, nói "gói tin đi tới đích X thì đi qua cửa Y". Mỗi subnet dùng đúng một route table.
> - **Internet Gateway (IGW)**: cửa nối VPC với Internet.
> - **Subnet public**: subnet có route table chứa đường `0.0.0.0/0 → Internet Gateway`. Không có đường đó là **subnet private**.
> - **AZ** (Availability Zone): một hoặc vài trung tâm dữ liệu độc lập trong region. `ap-southeast-1` có 3 AZ.

#### 1. VPC là gì, so với VPS

Hình dung bạn thuê cả một tầng văn phòng trống. Bạn tự chia phòng (subnet), tự quyết cửa nào mở ra đường lớn (Internet Gateway), tự treo biển chỉ đường ở mỗi phòng (route table). Đó là VPC.

| Trên VPS | Trên AWS | Ghi chú |
|---|---|---|
| Nhà cung cấp lo mạng, máy có IP public sẵn | Bạn tạo VPC, subnet, route table | Máy không tự có đường ra Internet |
| Một máy = một IP public | Mỗi máy có **IP private** trong VPC; IP public là tuỳ chọn | Máy trong subnet private chỉ có IP private |
| Firewall: `ufw`, `iptables` trên máy | **Security Group** và **Network ACL** | Học ở Bài 10 |
| Nhiều máy nói chuyện qua IP public hoặc mạng riêng của nhà cung cấp | Nói chuyện qua IP private trong cùng VPC, miễn phí trong cùng AZ | Khác AZ tốn phí truyền dữ liệu nhỏ |

Vài sự thật cần nhớ:

- VPC thuộc về **một region**. Subnet thuộc về **một AZ**. Muốn chịu được lỗi cả một AZ, bạn cần subnet ở ít nhất hai AZ.
- VPC, subnet, route table, Internet Gateway **không tính phí**. Tiền đến từ thứ bạn đặt vào: EC2, NAT Gateway, public IPv4...
- Một tài khoản có tối đa 5 VPC mỗi region (quota mặc định, xin tăng được).

##### 1.1. VPC mặc định

Mỗi region đã có sẵn một **default VPC**. Đó là lý do trên một tài khoản mới, bấm "Launch instance" là có máy chạy ngay mà không phải tạo mạng gì. Xem nó bằng CLI:

<details markdown="1">
<summary>CLI: xem default VPC và subnet của nó</summary>

```bash
aws ec2 describe-vpcs --filters Name=is-default,Values=true \
  --query "Vpcs[].{Id:VpcId,CIDR:CidrBlock,Default:IsDefault}"
```

```json
[
    {
        "Id": "vpc-5e447139",
        "CIDR": "172.31.0.0/16",
        "Default": true
    }
]
```

```bash
aws ec2 describe-subnets --filters Name=default-for-az,Values=true \
  --query "Subnets[].{AZ:AvailabilityZone,CIDR:CidrBlock,Default:DefaultForAz,Free:AvailableIpAddressCount,PublicIP:MapPublicIpOnLaunch}" \
  --output table
```

```
----------------------------------------------------------------------
|                           DescribeSubnets                          |
+------------------+------------------+----------+-------+-----------+
|        AZ        |      CIDR        | Default  | Free  | PublicIP  |
+------------------+------------------+----------+-------+-----------+
|  ap-southeast-1a |  172.31.16.0/20  |  True    |  4091 |  True     |
|  ap-southeast-1c |  172.31.0.0/20   |  True    |  4091 |  True     |
|  ap-southeast-1b |  172.31.32.0/20  |  True    |  4091 |  True     |
+------------------+------------------+----------+-------+-----------+
```
</details>

Default VPC dùng `172.31.0.0/16`, có một subnet `/20` ở mỗi AZ, có Internet Gateway, và **mọi subnet đều public** (cột `PublicIP` là `True`: máy nào tạo ra cũng có IP public).

Tiện để thử, nhưng không hợp cho ứng dụng thật: database sẽ nằm cạnh web server trong một mạng mở ra Internet. Từ bài này trở đi, todo API sống trong **VPC riêng** mà chúng ta tự thiết kế. Đừng xoá default VPC: một số công cụ và lab nhanh vẫn cần nó.

#### 2. CIDR: chọn dải IP cho VPC

##### 2.1. Đọc một CIDR

`10.0.0.0/16` nghĩa là: **16 bit đầu cố định** (`10.0`), 16 bit còn lại tự do. 16 bit tự do cho 2^16 = **65.536** địa chỉ, từ `10.0.0.0` đến `10.0.255.255`.

| CIDR | Số địa chỉ | Dải | Dùng cho |
|---|---|---|---|
| `10.0.0.0/16` | 65.536 | 10.0.0.0 → 10.0.255.255 | Cả VPC (lớn nhất AWS cho phép) |
| `10.0.0.0/20` | 4.096 | 10.0.0.0 → 10.0.15.255 | Subnet lớn, nhiều container/Lambda |
| `10.0.0.0/24` | 256 | 10.0.0.0 → 10.0.0.255 | Subnet phổ biến, dễ đọc |
| `10.0.0.0/28` | 16 | 10.0.0.0 → 10.0.0.15 | Nhỏ nhất AWS cho phép |

Mẹo nhẩm: mỗi lần **tăng prefix thêm 1**, số địa chỉ **chia đôi**. `/24` là 256, `/25` là 128, `/26` là 64.

##### 2.2. Năm địa chỉ AWS giữ lại

Trong mỗi subnet, AWS giữ **5 địa chỉ**: 4 địa chỉ đầu và địa chỉ cuối. Subnet `/24` có 256 địa chỉ, bạn dùng được **251**. Con số 251 này bạn sẽ thấy ngay trên console.

![Sơ đồ chia 10.0.0.0/16 thành các subnet /24: ô 0 và 1 cho public-a, public-b; ô 10 và 11 cho private-a, private-b; phần còn lại để trống. Phóng to 10.0.0.0/24: .0 địa chỉ mạng, .1 VPC router, .2 DNS của AWS, .3 AWS dự phòng, .255 broadcast; .4 đến .254 là 251 địa chỉ dùng được]({{ site.baseurl }}/assets/images/post_231/cidr-split.svg)

| Địa chỉ (subnet `10.0.0.0/24`) | AWS dùng để | Bạn cần nhớ gì |
|---|---|---|
| `10.0.0.0` | Địa chỉ mạng | Như mạng thường |
| `10.0.0.1` | **VPC router** của subnet | Gateway mặc định của mọi máy trong subnet. Lát nữa bạn thấy nó trong `ip route` |
| `10.0.0.2` | **DNS của AWS** (Route 53 Resolver) | Địa chỉ DNS chính thức là "đầu dải VPC + 2", tức `10.0.0.2` cho VPC `10.0.0.0/16` |
| `10.0.0.3` | Dự phòng cho sau này | Không dùng được |
| `10.0.0.255` | Broadcast | VPC không hỗ trợ broadcast, nhưng AWS vẫn giữ |

Công thức: **IP dùng được = 2^(32 − prefix) − 5**. Subnet mặc định `/20` có 4096 − 5 = **4091**, khớp cột `Free` ở trên.

##### 2.3. Chọn CIDR cho VPC thế nào

| Câu hỏi | Gợi ý | Vì sao |
|---|---|---|
| Dùng dải nào? | Dải private theo RFC 1918: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | Không đụng IP public của ai trên Internet |
| VPC to bao nhiêu? | `/16` cho môi trường chính. Không tốn thêm tiền | Đổi CIDR chính của VPC về sau **không được**; chỉ thêm được CIDR phụ |
| Tránh trùng với gì? | VPC khác (dev, staging, prod), mạng văn phòng, mạng on-premises, VPN | Hai mạng trùng dải không nối (peering, VPN) với nhau được. Học ở Bài 11 |
| Tránh dải nào? | `172.17.0.0/16` (Docker mặc định), `192.168.0.0/24`, `192.168.1.0/24` (router nhà) | Hay trùng trên laptop developer khi VPN vào |
| Có cần IPv6 không? | Chưa. Bật được về sau | Đề SAA hỏi IPv6 ít; lab này dùng IPv4 |

Một cách chia dễ nhớ cho nhiều môi trường: dev `10.0.0.0/16`, staging `10.1.0.0/16`, prod `10.2.0.0/16`. Không bao giờ trùng.

##### 2.4. Chia subnet cho todo API

Chúng ta chia `10.0.0.0/16` thành các subnet `/24`, theo quy ước: **số thứ ba nhỏ (0, 1) cho public, số 10 trở lên cho private**. Nhìn IP là biết máy đang ở tầng nào.

| Subnet | CIDR | AZ | Loại | Đặt gì vào (các bài sau) |
|---|---|---|---|---|
| `todo-public-a` | `10.0.0.0/24` | ap-southeast-1a | public | Load Balancer, NAT Gateway |
| `todo-public-b` | `10.0.1.0/24` | ap-southeast-1b | public | Load Balancer, NAT Gateway |
| `todo-private-a` | `10.0.10.0/24` | ap-southeast-1a | private | EC2/ECS chạy API, RDS |
| `todo-private-b` | `10.0.11.0/24` | ap-southeast-1b | private | EC2/ECS chạy API, RDS |

Vì sao hai AZ? Load Balancer (Bài 16) và RDS Multi-AZ (Bài 29) **bắt buộc** subnet ở ít nhất hai AZ. Làm đúng từ đầu thì sau này không phải đập đi xây lại.

> **AZ name và AZ ID.** Tên `ap-southeast-1a` ở tài khoản bạn có thể là một trung tâm dữ liệu khác với `ap-southeast-1a` ở tài khoản người khác. AWS xáo trộn tên để tải không dồn vào "1a". **AZ ID** (`apse1-az1`) thì giống nhau ở mọi tài khoản. Khi phối hợp giữa hai tài khoản, so bằng AZ ID.

#### 3. Route table và Internet Gateway

##### 3.1. Route table quyết định gói tin đi đâu

Mỗi route table là một danh sách `đích → cửa ra`. Một route table mới **luôn có sẵn** dòng:

| Destination | Target | Nghĩa |
|---|---|---|
| `10.0.0.0/16` | `local` | Mọi máy trong VPC nói chuyện được với nhau. Không xoá được |

Khi một máy gửi gói tin, VPC router tìm dòng có **prefix dài nhất khớp với đích** (longest prefix match). Gửi tới `10.0.11.5` thì khớp `10.0.0.0/16 → local`. Gửi tới `142.250.1.1` (Google) thì không dòng nào khớp, gói tin bị bỏ. Đó là lý do một VPC mới tinh **không ra được Internet**.

Quy tắc gắn:

- Mỗi subnet gắn với **đúng một** route table. Một route table gắn được nhiều subnet.
- Subnet không được gắn rõ ràng sẽ dùng **main route table** của VPC.
- Nên để main route table **chỉ có `local`**. Lỡ quên gắn một subnet mới thì nó private, không vô tình mở ra Internet.

##### 3.2. Internet Gateway

Internet Gateway là cửa ra Internet của VPC. Nó:

- **Miễn phí**, không giới hạn băng thông, AWS tự lo dự phòng. Bạn không phải chọn kích thước.
- Gắn vào **một VPC**; một VPC có **tối đa một** IGW.
- Làm NAT 1-1: máy có IP private `10.0.0.133` và IP public `18.x.x.x`. Bên trong máy chỉ biết IP private; IGW đổi qua lại khi gói tin đi ra, đi vào.

Gắn IGW vào VPC thôi **chưa đủ**. Phải thêm vào route table của subnet một dòng:

| Destination | Target | Nghĩa |
|---|---|---|
| `0.0.0.0/0` | `igw-...` | Mọi đích không thuộc VPC thì đi ra Internet Gateway |

##### 3.3. Vậy "subnet public" chính xác là gì

AWS không có nút "make this subnet public". Subnet public là **định nghĩa**:

> **Subnet public = subnet mà route table của nó có `0.0.0.0/0 → Internet Gateway`.**

Để một máy trong subnet public thật sự nói chuyện được với Internet, cần đủ **bốn** điều:

| # | Điều kiện | Thiếu thì sao |
|---|---|---|
| 1 | VPC có Internet Gateway | Không có cửa ra |
| 2 | Route table của subnet có `0.0.0.0/0 → igw` | Gói tin không biết đi đường nào, bị bỏ |
| 3 | Máy có **IP public** (tự cấp hoặc Elastic IP) | IGW không có địa chỉ nào để đổi, Internet không gọi tới được |
| 4 | Security Group (và NACL) cho phép cổng đó | Gói tin bị chặn ở "firewall" (Bài 10) |

Đề thi rất thích câu "EC2 trong subnet public nhưng không truy cập được". Đi lần lượt bốn dòng này là ra.

![Sơ đồ VPC todo-vpc 10.0.0.0/16 có Internet Gateway ở mép trên; hai AZ ap-southeast-1a và 1b; mỗi AZ có một subnet public (xanh lá, route table todo-public-rt) và một subnet private (xanh dương, route table todo-private-rt); EC2 web test 10.0.0.133 trong public-a; route table public có 10.0.0.0/16 local và 0.0.0.0/0 igw; route table private chỉ có local]({{ site.baseurl }}/assets/images/post_231/vpc-layout.svg)

##### 3.4. Public IPv4 tốn tiền

Từ tháng 2/2024, **mọi địa chỉ IPv4 public** tính **0,005 USD/giờ**, khoảng **3,6 USD/tháng** mỗi địa chỉ, kể cả IP tự cấp cho EC2. Elastic IP không gắn vào đâu cũng tính tiền. Hệ quả cho thiết kế:

- Chỉ thứ nào **cần** nhận kết nối từ Internet mới có IP public: Load Balancer, NAT Gateway. Máy chạy API nằm ở subnet private, không có IP public.
- Bật "tự cấp public IP" chỉ ở subnet public. Subnet private luôn tắt.

#### 4. Lab bằng console: wizard "VPC and more"

Console có một wizard tạo xong cả VPC, subnet, route table, IGW trong một màn hình. Dùng nó để **nhìn** mọi thành phần; phần CLI sẽ làm từng bước bằng tay để hiểu từng mảnh.

##### 4.1. Chọn kiểu tạo

Vào **VPC → Your VPCs → Create VPC**.

![Create VPC: Resources to create chọn VPC only hoặc VPC and more; Name tag; IPv4 CIDR block nhập tay hoặc lấy từ IPAM; IPv4 CIDR với ghi chú kích thước phải từ /16 đến /28; IPv6 CIDR block]({{ site.baseurl }}/assets/images/post_231/console-01-vpc-only.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Resources to create | `VPC only`: chỉ tạo VPC trống. `VPC and more`: tạo luôn subnet, route table, IGW, NAT, endpoint | `VPC and more` | `VPC only` khi bạn tự dựng từng phần (CLI, Terraform làm vậy) |
| Name tag | Tag `Name` hiện trên console | `todo-console` (wizard tự thêm hậu tố) | Luôn đặt, để phân biệt nhiều VPC |
| IPv4 CIDR block | Nhập tay, hoặc xin từ **IPAM** (công cụ quản lý dải IP cho nhiều tài khoản) | Nhập tay | Công ty lớn, nhiều tài khoản: dùng IPAM để không trùng |
| IPv4 CIDR | Dải IP của VPC, từ `/16` đến `/28` | `10.0.0.0/16` | Theo kế hoạch IP của công ty |
| IPv6 CIDR block | Thêm dải IPv6 (AWS cấp hoặc của bạn) | Không | Khi cần IPv6, hoặc muốn giảm số IPv4 public phải trả tiền |
| Tenancy | `Default`: máy chạy trên phần cứng dùng chung. `Dedicated`: phần cứng riêng | `Default` | Chỉ khi có yêu cầu tuân thủ hoặc license. Đắt hơn nhiều |

##### 4.2. Tên và CIDR

![VPC and more: Name tag auto-generation bật, tên todo-console; IPv4 CIDR 10.0.0.0/16 với 65,536 IPs; không IPv6; Tenancy Default]({{ site.baseurl }}/assets/images/post_231/console-02-vpc-and-more.jpg)

Bật **Name tag auto-generation** thì wizard đặt tên mọi thứ theo mẫu `todo-console-subnet-public1-ap-southeast-1a`, `todo-console-rtb-public`... Nhìn tên là biết nó thuộc VPC nào. Console cũng tính sẵn `10.0.0.0/16` là 65.536 IP.

##### 4.3. Số AZ và số subnet

![Number of Availability Zones: 2, chọn ap-southeast-1a (apse1-az1) và ap-southeast-1b (apse1-az2); Number of public subnets: 2; Number of private subnets: 2]({{ site.baseurl }}/assets/images/post_231/console-03-azs-subnets.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Number of Availability Zones | Trải subnet trên bao nhiêu AZ | 2 | 3 cho prod cần chịu lỗi tốt hơn. 1 chỉ để thử |
| Customize AZs | Chọn AZ cụ thể. Console hiện cả AZ ID | `1a` (`apse1-az1`), `1b` (`apse1-az2`) | Khi cần trùng AZ ID với tài khoản khác |
| Number of public subnets | Số subnet có route ra IGW. Phải là 0 hoặc bội số của số AZ | 2 (mỗi AZ một) | 0 nếu VPC chỉ chạy nội bộ |
| Number of private subnets | Số subnet không có route ra IGW | 2 | 4 nếu muốn tách tầng app và tầng database |

##### 4.4. CIDR của từng subnet

Mở **Customize subnets CIDR blocks** và sửa theo quy ước ở mục 2.4:

![Customize subnets CIDR blocks: public subnet ap-southeast-1a 10.0.0.0/24, ap-southeast-1b 10.0.1.0/24; private subnet ap-southeast-1a 10.0.10.0/24, ap-southeast-1b 10.0.11.0/24; mỗi subnet 256 IPs]({{ site.baseurl }}/assets/images/post_231/console-04-subnet-cidrs.jpg)

Mặc định wizard chia `/20` liên tiếp. Đổi sang `/24` và đặt private từ `10.0.10.0` cho dễ đọc. Console ghi "256 IPs" là tổng số địa chỉ; dùng được thật là 251.

##### 4.5. NAT Gateway và VPC Endpoint: để "None"

![NAT gateways: None, Regional - new, Zonal; banner giới thiệu regional NAT gateway; VPC endpoints: None hoặc S3 Gateway, đang chọn None]({{ site.baseurl }}/assets/images/post_231/console-05-nat-endpoints.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| NAT gateways | Cho subnet private đi ra Internet (một chiều). `Zonal`: một NAT mỗi AZ. `Regional`: kiểu mới, một NAT phục vụ mọi AZ | `None` | Bài 9. NAT tính tiền theo giờ, nên bài này chưa tạo |
| VPC endpoints | Đường riêng tới S3 không qua Internet | `None` | Bài 9 giải thích và tạo |
| Enable DNS hostnames | Máy có IP public được cấp tên DNS public (`ec2-18-x-x-x...`) | Bật | Gần như luôn bật |
| Enable DNS resolution | Máy trong VPC dùng được DNS của AWS (`10.0.0.2`) | Bật | Luôn bật. Tắt thì máy không phân giải được tên miền nào |

Hai tuỳ chọn DNS cuối nằm ngay dưới phần này. **Cả hai phải bật** nếu bạn dùng Route 53 private hosted zone hoặc VPC Interface Endpoint (Bài 9).

##### 4.6. Wizard tạo những gì

Bấm **Create VPC**. Wizard chạy từng bước và hiện danh sách:

![Create VPC workflow: Create VPC, Enable DNS hostnames, Enable DNS resolution, Verifying VPC creation, Create 4 subnets, Create internet gateway, Attach internet gateway to the VPC, Create route table, Create route, Associate route table, Create 2 private route tables, Associate route tables, Verifying route table creation; tất cả Success]({{ site.baseurl }}/assets/images/post_231/console-06-workflow-steps.jpg)

Đọc danh sách này sẽ thấy đúng công thức của mục 3: tạo VPC, tạo subnet, tạo IGW rồi **gắn** IGW vào VPC, tạo route table, **thêm route** `0.0.0.0/0`, và cuối cùng **gắn** route table vào subnet public. Phần CLI sẽ làm lại đúng từng bước này.

Một điểm khác: wizard tạo **một route table private cho mỗi AZ** (`rtb-private1`, `rtb-private2`). Nghe thừa, nhưng Bài 9 sẽ cần: mỗi AZ trỏ ra NAT Gateway của chính AZ đó.

##### 4.7. Trang chi tiết VPC

![VPC details: State Available, DNS hostnames Enabled, DNS resolution Enabled, Main route table, Main network ACL, Block Public Access Off, Tenancy default, Default VPC No, DHCP option set, IPv4 CIDR 10.0.0.0/16]({{ site.baseurl }}/assets/images/post_231/console-07-vpc-details.jpg)

| Trường | Nghĩa |
|---|---|
| DNS hostnames / DNS resolution | Hai tuỳ chọn ở mục 4.5 |
| Main route table | Route table dùng cho subnet chưa được gắn rõ. Wizard để nó chỉ có `local` |
| Main network ACL | "Firewall" cấp subnet mặc định, cho phép tất cả. Bài 10 |
| Block Public Access | Tính năng chặn mọi đường Internet của VPC ở cấp tài khoản. `Off` là bình thường |
| DHCP option set | Cấu hình DNS server, domain name cấp cho máy. Mặc định dùng DNS của AWS |
| Default VPC | `No`: đây là VPC bạn tạo, không phải VPC mặc định |

Tab **Resource map** vẽ toàn bộ quan hệ:

![Resource map: VPC todo-console-vpc; 4 subnet chia theo ap-southeast-1a và 1b; 4 route table gồm main, rtb-private1, rtb-private2, rtb-public; subnet public nối vào rtb-public, rtb-public nối sang Network connection todo-console-igw]({{ site.baseurl }}/assets/images/post_231/console-08-resource-map.jpg)

Đường nối từ `rtb-public` sang `todo-console-igw` chính là route `0.0.0.0/0`. Hai route table private không có đường nối ra ngoài.

##### 4.8. Bật tự cấp public IP cho subnet public

Có một điều wizard **không** làm: nó không bật tự cấp IPv4 public cho subnet public. Kiểm tra bằng CLI:

```bash
aws ec2 describe-subnets --filters Name=vpc-id,Values=vpc-039fe14eb5b8d56ca \
  --query "Subnets[].[Tags[?Key=='Name']|[0].Value,MapPublicIpOnLaunch]" --output text
```

```
todo-console-subnet-public1-ap-southeast-1a     False
todo-console-subnet-private2-ap-southeast-1b    False
todo-console-subnet-private1-ap-southeast-1a    False
todo-console-subnet-public2-ap-southeast-1b     False
```

AWS cố ý làm vậy, vì IP public tốn tiền (mục 3.4). Nếu bạn muốn EC2 trong subnet public tự có IP public: **Subnets → chọn subnet public → Actions → Edit subnet settings**.

![Edit subnet settings: Auto-assign IP settings, tick Enable auto-assign public IPv4 address; Resource-based name settings; Hostname type IP name]({{ site.baseurl }}/assets/images/post_231/console-09-subnet-auto-ip.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Enable auto-assign public IPv4 address | EC2 tạo trong subnet này tự có một IPv4 public | Bật cho subnet public | Tắt nếu chỉ đặt Load Balancer, NAT ở đây (chúng tự có IP) |
| Enable auto-assign customer-owned IPv4 | Chỉ dùng với AWS Outposts | Bỏ qua | Không dùng |
| Enable resource name DNS A record | Tạo bản ghi DNS theo tên instance (`i-0abc...`) | Tắt | Khi muốn gọi máy bằng ID thay vì IP |
| Hostname type | Tên máy dạng `ip-10-0-0-133` (IP name) hay `i-0abc...` (Resource name) | IP name | Resource name dễ tra cứu khi có nhiều máy |

Bật auto-assign không phải là thứ làm subnet thành public. Nó chỉ lo **điều kiện 3** trong bảng mục 3.3.

##### 4.9. Xem route table public

Vào **Route tables → todo-console-rtb-public**. Tab **Routes**:

![Route table todo-console-rtb-public, tab Routes: 0.0.0.0/0 target igw Active, 10.0.0.0/16 target local Active]({{ site.baseurl }}/assets/images/post_231/console-10-public-rt-routes.jpg)

Tab **Subnet associations**:

![Tab Subnet associations: 2 subnet gắn rõ ràng là todo-console-subnet-public1 (10.0.0.0/24) và public2 (10.0.1.0/24)]({{ site.baseurl }}/assets/images/post_231/console-11-public-rt-assoc.jpg)

| Cột | Nghĩa |
|---|---|
| Destination | Đích của gói tin, dạng CIDR |
| Target | Cửa ra: `local`, `igw-`, `nat-`, `vpce-`, `pcx-` (peering), `tgw-`... |
| Status | `Active`; hoặc `Blackhole` khi cửa ra đã bị xoá (ví dụ NAT Gateway đã xoá mà route còn) |
| Propagated | `Yes` nếu route do VPN/Direct Connect tự đẩy vào (Bài 11) |
| Route Origin | `Create Route Table` (dòng local tự có), `Create Route` (bạn thêm) |

Muốn đổi subnet nào public hay private, bạn chỉ cần **Edit subnet associations** ở đây. Không phải tạo lại subnet.

##### 4.10. Xoá VPC

VPC này chỉ để xem nên ta xoá ngay. **Your VPCs → chọn VPC → Actions → Delete VPC**:

![Delete VPC: VPC todo-console-vpc sẽ bị xoá; danh sách 8 tài nguyên cũng bị xoá theo gồm internet gateway, các route table, các subnet; ô gõ delete để xác nhận]({{ site.baseurl }}/assets/images/post_231/console-12-delete-vpc.jpg)

Console liệt kê và xoá luôn mọi thứ bên trong (subnet, route table, IGW). CLI thì không tự làm việc này, như bạn sẽ thấy ở mục 5.6.

#### 5. Làm bằng CLI: từng bước một

Phần này dựng lại VPC bằng tay để hiểu từng mảnh, rồi thả một máy web vào subnet public và thử. Đặt profile và region một lần:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
```

##### 5.1. Tạo VPC

<details markdown="1">
<summary>CLI: <code>create-vpc</code> và bật DNS hostnames</summary>

```bash
VPC=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 \
  --tag-specifications "ResourceType=vpc,Tags=[{Key=Name,Value=todo-vpc},{Key=Project,Value=aws-lab}]" \
  --query Vpc.VpcId --output text)
aws ec2 describe-vpcs --vpc-ids $VPC \
  --query "Vpcs[0].{VpcId:VpcId,CidrBlock:CidrBlock,State:State,DhcpOptionsId:DhcpOptionsId,InstanceTenancy:InstanceTenancy}"
```

```json
{
    "VpcId": "vpc-08c7c3c59cadaa453",
    "CidrBlock": "10.0.0.0/16",
    "State": "available",
    "DhcpOptionsId": "dopt-80301ce7",
    "InstanceTenancy": "default"
}
```

```bash
aws ec2 modify-vpc-attribute --vpc-id $VPC --enable-dns-hostnames '{"Value":true}'
```
</details>

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--cidr-block` | Dải IPv4 chính | `10.0.0.0/16` | Theo kế hoạch IP |
| `--instance-tenancy` | `default` hoặc `dedicated` | Bỏ trống (`default`) | Yêu cầu phần cứng riêng |
| `--amazon-provided-ipv6-cidr-block` | Xin AWS cấp một `/56` IPv6 | Không | Khi dùng IPv6 |
| `--tag-specifications` | Gắn tag ngay lúc tạo | `Name`, `Project` | Luôn gắn |
| `modify-vpc-attribute --enable-dns-hostnames` | Bật tên DNS public. Mỗi lần gọi chỉ đổi được **một** thuộc tính | `true` | Qua CLI, mặc định là **tắt**; console và Terraform module thường bật sẵn |

##### 5.2. Tạo bốn subnet

<details markdown="1">
<summary>CLI: <code>create-subnet</code> × 4</summary>

```bash
mk_subnet() {  # tên, CIDR, AZ
  aws ec2 create-subnet --vpc-id $VPC --cidr-block $2 --availability-zone $3 \
    --tag-specifications "ResourceType=subnet,Tags=[{Key=Name,Value=$1},{Key=Project,Value=aws-lab}]" \
    --query Subnet.SubnetId --output text
}
PUB_A=$(mk_subnet todo-public-a  10.0.0.0/24  ap-southeast-1a)
PUB_B=$(mk_subnet todo-public-b  10.0.1.0/24  ap-southeast-1b)
PRI_A=$(mk_subnet todo-private-a 10.0.10.0/24 ap-southeast-1a)
PRI_B=$(mk_subnet todo-private-b 10.0.11.0/24 ap-southeast-1b)
```

Một subnet vừa tạo trông thế này:

```json
{
    "SubnetId": "subnet-0dbee876e52ca79ba",
    "VpcId": "vpc-08c7c3c59cadaa453",
    "CidrBlock": "10.0.0.0/24",
    "AvailabilityZone": "ap-southeast-1a",
    "AvailabilityZoneId": "apse1-az1",
    "AvailableIpAddressCount": 251,
    "MapPublicIpOnLaunch": false,
    "DefaultForAz": false,
    "State": "available"
}
```

```bash
aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC \
  --query "Subnets[].{Name:Tags[?Key=='Name']|[0].Value,AZ:AvailabilityZone,CIDR:CidrBlock,Free:AvailableIpAddressCount}" \
  --output table
```

```
---------------------------------------------------------------
|                       DescribeSubnets                       |
+-----------------+----------------+-------+------------------+
|       AZ        |     CIDR       | Free  |      Name        |
+-----------------+----------------+-------+------------------+
|  ap-southeast-1a|  10.0.0.0/24   |  251  |  todo-public-a   |
|  ap-southeast-1b|  10.0.1.0/24   |  251  |  todo-public-b   |
|  ap-southeast-1a|  10.0.10.0/24  |  251  |  todo-private-a  |
|  ap-southeast-1b|  10.0.11.0/24  |  251  |  todo-private-b  |
+-----------------+----------------+-------+------------------+
```
</details>

| Tham số / trường | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--cidr-block` | Phải nằm trong CIDR của VPC và không trùng subnet khác | `/24` | `/20` hoặc lớn hơn cho subnet chạy nhiều container, Lambda trong VPC |
| `--availability-zone` / `--availability-zone-id` | Chọn AZ theo tên hoặc theo ID | Theo tên | Theo ID khi cần khớp với tài khoản khác |
| `AvailableIpAddressCount` | Số IP còn trống: 256 − 5 = **251** | | |
| `MapPublicIpOnLaunch` | Tự cấp IP public. Mặc định `false` | Bật cho public ở bước sau | |
| `DefaultForAz` | Có phải subnet của default VPC không | `false` | |

Lúc này cả bốn subnet đều **giống hệt nhau**. Chưa có cái nào public cả.

##### 5.3. Internet Gateway và route table

<details markdown="1">
<summary>CLI: xem main route table, tạo và gắn IGW, tạo route table public</summary>

Main route table chỉ có dòng `local`:

```bash
aws ec2 describe-route-tables --filters Name=vpc-id,Values=$VPC \
  --query "RouteTables[].{Id:RouteTableId,Main:Associations[0].Main,Routes:Routes[].[DestinationCidrBlock,GatewayId]}"
```

```json
[
    {
        "Id": "rtb-085bc963740807f7e",
        "Main": true,
        "Routes": [
            [
                "10.0.0.0/16",
                "local"
            ]
        ]
    }
]
```

Tạo và gắn Internet Gateway:

```bash
IGW=$(aws ec2 create-internet-gateway \
  --tag-specifications "ResourceType=internet-gateway,Tags=[{Key=Name,Value=todo-igw},{Key=Project,Value=aws-lab}]" \
  --query InternetGateway.InternetGatewayId --output text)
aws ec2 attach-internet-gateway --internet-gateway-id $IGW --vpc-id $VPC
aws ec2 describe-internet-gateways --internet-gateway-ids $IGW \
  --query "InternetGateways[0].{Id:InternetGatewayId,Attachments:Attachments}"
```

```json
{
    "Id": "igw-07dc3c3edb87da86e",
    "Attachments": [
        {
            "State": "available",
            "VpcId": "vpc-08c7c3c59cadaa453"
        }
    ]
}
```

Tạo route table public, thêm đường ra Internet, gắn vào hai subnet public:

```bash
RT_PUB=$(aws ec2 create-route-table --vpc-id $VPC \
  --tag-specifications "ResourceType=route-table,Tags=[{Key=Name,Value=todo-public-rt},{Key=Project,Value=aws-lab}]" \
  --query RouteTable.RouteTableId --output text)
aws ec2 create-route --route-table-id $RT_PUB --destination-cidr-block 0.0.0.0/0 --gateway-id $IGW
```

```json
{
    "Return": true
}
```

```bash
aws ec2 associate-route-table --route-table-id $RT_PUB --subnet-id $PUB_A
```

```json
{
    "AssociationId": "rtbassoc-01a1da052970061bc",
    "AssociationState": {
        "State": "associated"
    }
}
```

Làm tương tự cho `$PUB_B`. Với subnet private, tạo `todo-private-rt` (không thêm route nào) và gắn vào `$PRI_A`, `$PRI_B`. Cuối cùng bật tự cấp IP public cho subnet public:

```bash
aws ec2 modify-subnet-attribute --subnet-id $PUB_A --map-public-ip-on-launch
aws ec2 modify-subnet-attribute --subnet-id $PUB_B --map-public-ip-on-launch
```

Xem cả ba route table:

```
--------------------------------------------------------------------------------------------------
|                                       DescribeRouteTables                                      |
+------+------------------+----------------------------------------------------------+-----------+
| Main |      Name        |                         Routes                           |  Subnets  |
+------+------------------+----------------------------------------------------------+-----------+
|  None|  todo-public-rt  |  10.0.0.0/16-> local, 0.0.0.0/0-> igw-07dc3c3edb87da86e  |  2        |
|  None|  todo-private-rt |  10.0.0.0/16-> local                                     |  2        |
|  True|  None            |  10.0.0.0/16-> local                                     |  0        |
+------+------------------+----------------------------------------------------------+-----------+
```
</details>

| Lệnh / tham số | Nghĩa là gì | Ghi chú |
|---|---|---|
| `create-internet-gateway` | Tạo IGW, lúc này chưa thuộc VPC nào | Trạng thái "detached" |
| `attach-internet-gateway` | Gắn IGW vào VPC | Một VPC chỉ gắn được một IGW |
| `create-route-table --vpc-id` | Route table mới, tự có dòng `local` | |
| `create-route --destination-cidr-block --gateway-id` | Thêm một dòng route | Cửa ra khác dùng `--nat-gateway-id`, `--vpc-peering-connection-id`, `--transit-gateway-id`... |
| `associate-route-table` | Gắn subnet vào route table. Trả về `AssociationId` | Đổi sang route table khác: `replace-route-table-association` |
| `modify-subnet-attribute --map-public-ip-on-launch` | Bật tự cấp IP public | Tắt: `--no-map-public-ip-on-launch` |

##### 5.4. Thử nghiệm: máy web trong subnet public

Bây giờ kiểm chứng định nghĩa "subnet public". Tạo một Security Group cho phép cổng 80 **chỉ từ IP của bạn**, rồi chạy một EC2 nhỏ nhất (`t4g.nano`) có một web server Python đơn giản. EC2 học kỹ ở Bài 12; ở đây chỉ cần nó trả lời HTTP.

<details markdown="1">
<summary>CLI: tạo Security Group và EC2 thử</summary>

File `web-userdata.sh` (chạy một lần khi máy khởi động):

```bash
#!/bin/bash
mkdir -p /srv/web && cd /srv/web
echo "Hello from $(hostname) in $(cloud-init query availability_zone 2>/dev/null)" > index.html
nohup python3 -m http.server 80 >/var/log/web.log 2>&1 &
```

```bash
MYIP=$(curl -s https://checkip.amazonaws.com)   # ví dụ 203.0.113.25
SG=$(aws ec2 create-security-group --group-name todo-web-test-sg \
  --description "HTTP from my IP" --vpc-id $VPC --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SG --protocol tcp --port 80 --cidr $MYIP/32

AMI=$(aws ssm get-parameter \
  --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)
I=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.nano \
  --subnet-id $PUB_A --security-group-ids $SG \
  --user-data file://web-userdata.sh --metadata-options HttpTokens=required \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-net-test},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)
aws ec2 wait instance-running --instance-ids $I
PIP=$(aws ec2 describe-instances --instance-ids $I \
  --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
```
</details>

Máy có IP private `10.0.0.133` (trong `10.0.0.0/24`) và một IP public do subnet tự cấp. Đợi khoảng 30 giây cho web server khởi động rồi gọi:

```bash
curl -m 5 http://$PIP/
```

```
Hello from ip-10-0-0-133.ap-southeast-1.compute.internal in ap-southeast-1a
```

Đủ cả bốn điều kiện: có IGW, có route, có IP public, Security Group mở cổng 80.

##### 5.5. Xoá một dòng route, máy "biến mất"

Giờ xoá đúng dòng `0.0.0.0/0` trong route table public. Không đụng tới EC2, Security Group hay IGW:

```bash
aws ec2 delete-route --route-table-id $RT_PUB --destination-cidr-block 0.0.0.0/0
curl -m 5 http://$PIP/
```

```
curl: (28) Connection timed out after 5006 milliseconds
```

Máy vẫn chạy, vẫn có IP public, Security Group vẫn mở. Nhưng gói tin trả lời từ máy không có đường quay về Internet, nên laptop chờ đến hết giờ. **Subnet này vừa trở thành private.**

Thêm lại route, mọi thứ hoạt động ngay:

```bash
aws ec2 create-route --route-table-id $RT_PUB --destination-cidr-block 0.0.0.0/0 --gateway-id $IGW
curl -m 5 http://$PIP/
```

```
Hello from ip-10-0-0-133.ap-southeast-1.compute.internal in ap-southeast-1a
```

> Lỗi **timeout** (không có trả lời) thường là do **route hoặc firewall**. Lỗi **connection refused** (bị từ chối ngay) nghĩa là gói tin đã tới máy, nhưng không có chương trình nào nghe ở cổng đó. Phân biệt được hai lỗi này giúp bạn debug mạng nhanh hơn nhiều.

##### 5.6. Dọn: CLI không tự xoá tài nguyên bên trong

<details markdown="1">
<summary>CLI: xoá VPC và mọi thứ bên trong theo đúng thứ tự</summary>

Thử xoá VPC ngay:

```bash
aws ec2 delete-vpc --vpc-id $VPC
```

```
An error occurred (DependencyViolation) when calling the DeleteVpc operation: The vpc 'vpc-08c7c3c59cadaa453' has dependencies and cannot be deleted.
```

Phải xoá từ trong ra ngoài:

```bash
aws ec2 terminate-instances --instance-ids $I
aws ec2 wait instance-terminated --instance-ids $I
aws ec2 delete-security-group --group-id $SG
aws ec2 detach-internet-gateway --internet-gateway-id $IGW --vpc-id $VPC
aws ec2 delete-internet-gateway --internet-gateway-id $IGW
for s in $PUB_A $PUB_B $PRI_A $PRI_B; do aws ec2 delete-subnet --subnet-id $s; done
for r in $(aws ec2 describe-route-tables --filters Name=vpc-id,Values=$VPC \
    --query "RouteTables[?Associations[0].Main!=\`true\`].RouteTableId" --output text); do
  aws ec2 delete-route-table --route-table-id $r
done
aws ec2 delete-vpc --vpc-id $VPC
```

Main route table, main network ACL và default Security Group tự mất theo VPC.
</details>

Thứ tự xoá là: **máy** trước, rồi **Security Group**, rồi **IGW** (gỡ khỏi VPC rồi mới xoá), sau đó **subnet**, **route table**, và cuối cùng là **VPC**. Đây cũng là một lý do nên dùng Terraform: nó tự tính ra thứ tự này.

#### 6. Làm bằng Terraform: stack mạng dùng cho cả series

Từ bài này, chúng ta có một thư mục Terraform mới `infra/network`. Các bài sau (EC2, Load Balancer, RDS, ECS) sẽ đọc output của nó.

```
aws-todo/infra/network/
├── versions.tf     # giống các bài trước: aws ~> 6.0
├── providers.tf    # region, profile, default_tags Project=aws-lab
├── variables.tf
├── main.tf
└── outputs.tf
```

##### 6.1. Biến: mô tả subnet bằng một map

<details markdown="1">
<summary><code>variables.tf</code></summary>

```hcl
variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "aws_profile" {
  type    = string
  default = "admin"
}

variable "vpc_cidr" {
  description = "Dải IP của cả VPC"
  type        = string
  default     = "10.0.0.0/16"
}

# Mỗi subnet: tên => { cidr, az, public }
variable "subnets" {
  type = map(object({
    cidr   = string
    az     = string
    public = bool
  }))
  default = {
    public-a  = { cidr = "10.0.0.0/24", az = "ap-southeast-1a", public = true }
    public-b  = { cidr = "10.0.1.0/24", az = "ap-southeast-1b", public = true }
    private-a = { cidr = "10.0.10.0/24", az = "ap-southeast-1a", public = false }
    private-b = { cidr = "10.0.11.0/24", az = "ap-southeast-1b", public = false }
  }
}
```
</details>

Thêm một subnet (ví dụ tầng database `10.0.20.0/24`) chỉ là thêm một dòng vào map. Không phải chép thêm resource.

##### 6.2. Tài nguyên

<details markdown="1">
<summary><code>main.tf</code></summary>

```hcl
# ---------- VPC ----------
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true # máy trong VPC hỏi DNS được (mặc định đã bật)
  enable_dns_hostnames = true # máy có public IP được cấp tên DNS public

  tags = { Name = "todo-vpc" }
}

# ---------- Subnet ----------
resource "aws_subnet" "this" {
  for_each = var.subnets

  vpc_id                  = aws_vpc.main.id
  cidr_block              = each.value.cidr
  availability_zone       = each.value.az
  map_public_ip_on_launch = each.value.public # chỉ subnet public tự cấp public IP

  tags = { Name = "todo-${each.key}" }
}

# ---------- Internet Gateway ----------
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "todo-igw" }
}

# ---------- Route table cho subnet public ----------
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "todo-public-rt" }
}

resource "aws_route" "public_internet" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main.id
}

# ---------- Route table cho subnet private (chỉ có route local) ----------
resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "todo-private-rt" }
}

# ---------- Gắn subnet vào route table ----------
resource "aws_route_table_association" "this" {
  for_each = var.subnets

  subnet_id      = aws_subnet.this[each.key].id
  route_table_id = each.value.public ? aws_route_table.public.id : aws_route_table.private.id
}
```
</details>

| Resource | Tham số đáng chú ý | Ghi chú |
|---|---|---|
| `aws_vpc` | `cidr_block`, `enable_dns_support`, `enable_dns_hostnames` | Terraform mặc định `enable_dns_hostnames = false`, phải bật tay |
| `aws_subnet` | `for_each = var.subnets`, `map_public_ip_on_launch` | `for_each` tạo 4 subnet với địa chỉ `aws_subnet.this["public-a"]`... |
| `aws_internet_gateway` | `vpc_id` | Tạo và gắn trong một resource |
| `aws_route_table` + `aws_route` | Route tách riêng thành resource | Viết route **trong** `aws_route_table` (khối `route {}`) cũng được, nhưng đừng trộn hai cách cho cùng một bảng: Terraform sẽ xoá qua xoá lại |
| `aws_route_table_association` | Biểu thức `each.value.public ? public : private` | Đổi subnet từ public sang private chỉ là sửa `public = false` |

Vì sao có **một** route table private cho cả hai AZ, khác wizard? Bài này chưa có NAT nên hai AZ giống nhau. Bài 9 sẽ cân nhắc chuyện tách.

<details markdown="1">
<summary><code>outputs.tf</code></summary>

```hcl
output "vpc_id" {
  value = aws_vpc.main.id
}

output "public_subnet_ids" {
  value = [for k, s in aws_subnet.this : s.id if var.subnets[k].public]
}

output "private_subnet_ids" {
  value = [for k, s in aws_subnet.this : s.id if !var.subnets[k].public]
}

output "private_route_table_id" {
  value = aws_route_table.private.id
}
```
</details>

##### 6.3. Plan và apply

<details markdown="1">
<summary><code>terraform plan</code> (rút gọn)</summary>

```bash
cd aws-todo/infra/network
terraform init
terraform plan -out tfplan
```

```
  # aws_subnet.this["public-a"] will be created
  + resource "aws_subnet" "this" {
      + availability_zone                              = "ap-southeast-1a"
      + availability_zone_id                           = (known after apply)
      + cidr_block                                     = "10.0.0.0/24"
      + map_public_ip_on_launch                        = true
      + tags                                           = {
          + "Name" = "todo-public-a"
        }
      + tags_all                                       = {
          + "ManagedBy" = "terraform"
          + "Name"      = "todo-public-a"
          + "Project"   = "aws-lab"
        }
      + vpc_id                                         = (known after apply)
      ...
    }

  # aws_vpc.main will be created
  + resource "aws_vpc" "main" {
      + cidr_block                           = "10.0.0.0/16"
      + default_network_acl_id               = (known after apply)
      + default_route_table_id               = (known after apply)
      + default_security_group_id            = (known after apply)
      + enable_dns_hostnames                 = true
      + enable_dns_support                   = true
      + instance_tenancy                     = "default"
      + main_route_table_id                  = (known after apply)
      ...
    }

Plan: 13 to add, 0 to change, 0 to destroy.
```
</details>

13 tài nguyên: 1 VPC, 4 subnet, 1 IGW, 2 route table, 1 route, 4 association.

<details markdown="1">
<summary><code>terraform apply</code></summary>

```bash
terraform apply tfplan
```

```
aws_route_table_association.this["private-a"]: Creation complete after 1s [id=rtbassoc-0413a3d576bd39a2f]
aws_route_table_association.this["public-a"]: Creation complete after 1s [id=rtbassoc-03a24a08d304a1aa9]
aws_route_table_association.this["private-b"]: Creation complete after 1s [id=rtbassoc-01e047a011a1ad566]
aws_route_table_association.this["public-b"]: Creation complete after 1s [id=rtbassoc-0059bcb3524739c93]

Apply complete! Resources: 13 added, 0 changed, 0 destroyed.

Outputs:

private_route_table_id = "rtb-05a24bd2e91503353"
private_subnet_ids = [
  "subnet-01e71865df0527b83",
  "subnet-0f284a9265b64c077",
]
public_subnet_ids = [
  "subnet-09f1a44ab8d51536c",
  "subnet-07b1cf9811eb17ed2",
]
vpc_id = "vpc-03bee699b4f3f2d20"
```
</details>

Cả stack tạo trong vài giây. **Giữ stack này lại**: Bài 9, 10, 11 thêm NAT, endpoint, Security Group, peering vào chính VPC này. Nó không tốn đồng nào khi chưa có gì chạy bên trong.

#### 7. Kiểm tra: cấu hình đã chạy đúng chưa

Trên VPS, cấu hình mạng xong bạn `ping` hoặc `curl` thử là biết. Trên AWS, một tài nguyên có thể **được tạo thành công** mà vẫn **không làm đúng việc**. Ví dụ subnet tạo xong, nhưng quên gắn route table, nên nó không phải subnet public. Vì vậy sau mỗi lần cấu hình, kiểm tra theo ba tầng:

| Tầng | Câu hỏi | Công cụ |
|---|---|---|
| 1. Đọc lại cấu hình | AWS đã lưu đúng cái mình muốn chưa? | Lệnh `describe-*`, `get-*`, `list-*`; `terraform plan` |
| 2. Hỏi AWS "theo cấu hình này thì có được không" | Đường đi có thông không, quyền có đủ không? Chưa cần gửi gói tin nào | VPC Reachability Analyzer (Bài 10), IAM Policy Simulator (Bài 5) |
| 3. Thử thật | Ứng dụng có thật sự tới được nơi cần tới? | `curl`, kiểm tra cổng TCP, DNS, chạy **từ đúng máy** ứng dụng sẽ chạy |

Về `ping`: nó dùng giao thức ICMP, mà Security Group mặc định **chặn ICMP**. Ping không trả lời chưa chắc mạng hỏng. Hãy thử **đúng cổng** ứng dụng dùng (80, 443, 8080, 5432...).

##### 7.1. Đọc lại cấu hình VPC

Subnet nào tự cấp IP public, còn bao nhiêu IP trống:

```bash
aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC --output table \
  --query "sort_by(Subnets,&CidrBlock)[].[Tags[?Key=='Name']|[0].Value,CidrBlock,AvailabilityZone,MapPublicIpOnLaunch,AvailableIpAddressCount]"
```

```
-----------------------------------------------------------------------
|                           DescribeSubnets                           |
+-----------------+---------------+-------------------+--------+------+
|  todo-public-a  |  10.0.0.0/24  |  ap-southeast-1a  |  True  |  251 |
|  todo-public-b  |  10.0.1.0/24  |  ap-southeast-1b  |  True  |  251 |
|  todo-private-a |  10.0.10.0/24 |  ap-southeast-1a  |  False |  251 |
|  todo-private-b |  10.0.11.0/24 |  ap-southeast-1b  |  False |  251 |
+-----------------+---------------+-------------------+--------+------+
```

Cột thứ tư là `MapPublicIpOnLaunch`: `True` chỉ ở hai subnet public. Cột cuối là 251 = 256 − 5 IP AWS giữ lại (mục 2.2).

IGW đã gắn vào VPC chưa, route table public có đúng route và gắn đúng subnet chưa:

```bash
aws ec2 describe-internet-gateways --filters Name=attachment.vpc-id,Values=$VPC \
  --query "InternetGateways[].Attachments[].[VpcId,State]" --output text
aws ec2 describe-route-tables --filters Name=tag:Name,Values=todo-public-rt \
  --query "RouteTables[0].Routes[].[DestinationCidrBlock,GatewayId,State]" --output text
aws ec2 describe-route-tables --filters Name=tag:Name,Values=todo-public-rt \
  --query "RouteTables[0].Associations[].SubnetId" --output text
```

```
vpc-03bee699b4f3f2d20	available
10.0.0.0/16	local	active
0.0.0.0/0	igw-04cab3ec86b61a56b	active
subnet-07b1cf9811eb17ed2	subnet-09f1a44ab8d51536c
```

| Kiểm tra | Kết quả đúng | Nếu sai thì |
|---|---|---|
| IGW attachment | `available` | IGW tạo rồi nhưng chưa `attach-internet-gateway` |
| Route `0.0.0.0/0` | Trỏ `igw-...`, trạng thái `active` | `blackhole`: target đã bị xoá. Không có dòng này: subnet là private |
| Associations | Đúng hai subnet public | Subnet không có trong danh sách sẽ dùng **main route table** (chỉ có `local`) |
| `MapPublicIpOnLaunch` | `True` ở subnet public | EC2 mới không có IP public, không gọi được từ Internet |

Lệnh này quét cả VPC tìm route hỏng:

```bash
aws ec2 describe-route-tables --filters Name=vpc-id,Values=$VPC Name=route.state,Values=blackhole \
  --query "length(RouteTables)"
```

```
0
```

##### 7.2. Terraform: AWS có còn khớp với code không

Sau `apply`, và mỗi lần quay lại làm việc, chạy:

```bash
terraform plan
```

```
No changes. Your infrastructure matches the configuration.

Terraform has compared your real infrastructure against your configuration
and found no differences, so no changes are needed.
```

Nếu ai đó sửa tay trên console (ví dụ xoá route `0.0.0.0/0` như mục 5.5), `plan` sẽ báo sẽ tạo lại dòng route đó. Đây là cách phát hiện **drift** (lệch giữa code và thực tế). Trong script tự động, dùng `terraform plan -detailed-exitcode`: thoát mã `0` là khớp, `2` là có thay đổi, `1` là lỗi.

##### 7.3. Thử thật

Mục 5.4 và 5.5 chính là tầng 3: `curl http://$PIP/` từ laptop.

- Có trả lời: đủ bốn điều kiện của subnet public (mục 3.3).
- Timeout: thiếu một trong các điều kiện về route, IP public, Security Group.
- Refused: mạng đã thông, nhưng không có chương trình nào nghe ở cổng đó.

Khi đứng **trên chính máy EC2** (Session Manager, Bài 13), hai lệnh có sẵn trên Amazon Linux giúp kiểm tra nhanh:

```bash
curl -s https://checkip.amazonaws.com   # IP public mà Internet nhìn thấy
ip route                                # default gateway của subnet (VPC router, .1)
```

Ở máy trong subnet public, lệnh đầu trả về IP public của chính máy. Ở máy private có NAT, nó trả về IP của NAT (Bài 9).

#### Dọn tài nguyên

| Tài nguyên | Cách dọn | Ghi chú |
|---|---|---|
| VPC console `todo-console-vpc` | Actions → Delete VPC (mục 4.10) | Console tự xoá cả các tài nguyên bên trong |

| VPC CLI, EC2, Security Group | Mục 5.6 | EC2 và IP public là thứ duy nhất tốn tiền trong bài |
| Stack Terraform `infra/network` | **Giữ lại** cho Bài 9–11 | Miễn phí. Nếu nghỉ lâu: `terraform destroy` |

Kiểm tra không còn EC2 nào đang chạy và không còn IP public nào bị giữ:

```bash
aws ec2 describe-instances --filters Name=instance-state-name,Values=running,pending \
  --query "Reservations[].Instances[].InstanceId"
aws ec2 describe-addresses --query "Addresses[].PublicIp"
```

Cả hai trả về `[]` là xong.

#### Tóm tắt

- **VPC** là mạng riêng trong một region; **subnet** là một phần dải IP, nằm trong **một AZ**. Dùng ít nhất hai AZ.
- CIDR: prefix tăng 1 thì số địa chỉ chia đôi. Mỗi subnet mất **5 địa chỉ** cho AWS. VPC từ `/16` đến `/28`. Chọn dải không trùng với mạng nào bạn có thể phải nối vào.
- **Route table** quyết định gói tin đi đâu, theo prefix dài nhất. Mỗi subnet một route table; giữ main route table chỉ có `local`.
- **Internet Gateway** miễn phí, một cái mỗi VPC, làm NAT 1-1 cho máy có IP public.
- **Subnet public = route table có `0.0.0.0/0 → igw`.** Máy cần thêm IP public và Security Group mở cổng.
- Public IPv4 tính **0,005 USD/giờ**. Chỉ cho IP public thứ thật sự phải nhận kết nối từ Internet.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "EC2 trong subnet public không truy cập được từ Internet" | Kiểm tra 4 điều: IGW gắn chưa, route `0.0.0.0/0 → igw`, có public IP/EIP, Security Group/NACL |
| "Subnet private", "không được truy cập trực tiếp từ Internet" | Route table không có route tới IGW |
| "High availability" cho tầng mạng | Subnet ở ít nhất 2 AZ; Load Balancer, RDS Multi-AZ cần điều đó |
| "Nối hai VPC/mạng on-premises", "CIDR trùng nhau" | Không nối được khi CIDR chồng lấn; phải thiết kế dải không trùng từ đầu |
| "Hết IP trong subnet", "cần thêm dải IP" | Thêm **secondary CIDR** cho VPC, tạo subnet mới. Không sửa được CIDR của subnet có sẵn |
| "Bao nhiêu IP dùng được trong subnet /28" | 16 − 5 = **11** |
| "Cùng AZ giữa hai tài khoản" | So sánh bằng **AZ ID**, không phải AZ name |
| "Giảm chi phí IPv4 public" | Bỏ IP public trên EC2, đặt sau Load Balancer; cân nhắc IPv6 |

#### Câu hỏi ôn tập

**Câu 1.** Một EC2 trong subnet có route table gồm `10.0.0.0/16 → local` và `0.0.0.0/0 → igw-1234`. EC2 có IP public, nhưng `curl` từ laptop bị timeout. Security Group cho phép cổng 80 từ `0.0.0.0/0`. Nguyên nhân **có thể** nhất?

- A. Subnet chưa bật "auto-assign public IPv4".
- B. Network ACL của subnet đang chặn traffic.

- C. VPC chưa bật DNS hostnames.
- D. Thiếu route `0.0.0.0/0 → local`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** IGW, route, IP public, Security Group đều đã ổn; lớp còn lại là Network ACL (Bài 10). A không liên quan vì máy đã có IP public. C chỉ ảnh hưởng tên DNS, không ảnh hưởng kết nối bằng IP. D không tồn tại.
</details>

**Câu 2.** Cần một subnet chứa được ít nhất 30 EC2. Subnet nhỏ nhất nào đủ?

- A. `/28`
- B. `/27`
- C. `/26`
- D. `/25`

<details markdown="1">
<summary>Đáp án</summary>

**C.** `/27` có 32 − 5 = 27 IP, không đủ 30. `/26` có 64 − 5 = 59. Câu này bẫy ở 5 địa chỉ AWS giữ lại.
</details>

**Câu 3.** Công ty có mạng văn phòng `10.0.0.0/16` và sắp nối với AWS qua VPN. Chọn CIDR cho VPC thế nào?

- A. `10.0.0.0/16`, giống văn phòng cho dễ nhớ.
- B. `10.1.0.0/16` hoặc một dải private khác không trùng văn phòng.
- C. Dải IP public bất kỳ để tránh trùng.
- D. Không quan trọng, AWS tự NAT khi đi qua VPN.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Hai mạng trùng dải thì không định tuyến được với nhau. C dùng IP public của người khác, gây lỗi khi truy cập dịch vụ đó. D sai: Site-to-Site VPN không tự NAT.
</details>

**Câu 4.** Một kỹ sư tạo subnet mới nhưng quên gắn route table. Subnet đó sẽ:

- A. Không có route nào, máy trong đó không nói chuyện được với ai.
- B. Dùng main route table của VPC.
- C. Tự động dùng route table public.
- D. Bị AWS từ chối tạo.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Subnet không gắn rõ ràng dùng main route table. Đó là lý do nên giữ main route table chỉ có `local`: subnet "bị quên" sẽ là private, an toàn hơn.
</details>

**Câu 5.** Ứng dụng web cần chịu được sự cố của một AZ. Thiết kế mạng tối thiểu nào hợp lý?

- A. Một VPC, một subnet public `/16` chứa mọi thứ.
- B. Hai VPC ở hai region, mỗi VPC một subnet.
- C. Một VPC, subnet public và private ở **mỗi** trong hai AZ.
- D. Một VPC, một subnet trải trên hai AZ.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Subnet nằm trong đúng một AZ (D sai), nên cần subnet ở hai AZ. A đặt mọi thứ vào một AZ và một subnet public. B là thiết kế đa region, vượt yêu cầu và phức tạp hơn nhiều.
</details>

Subnet private của chúng ta đang an toàn, nhưng cũng "câm": máy trong đó không tải được package, không gọi được S3, không kết nối được SSM. Bài tiếp theo mở đường ra cho nó theo hai cách, **NAT Gateway** và **VPC Endpoint**, và so sánh chi phí để bạn biết khi nào dùng cách nào.
