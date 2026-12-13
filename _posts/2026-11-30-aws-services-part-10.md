---
layout: post
title:  "233. AWS cho backend developer (Bài 10: VPC phần 3: Security Group và Network ACL, từng trường của một rule)."
date:   2026-11-30 09:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC, Security Group, Network ACL, Firewall, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 10
---
Trên VPS, bạn chặn cổng bằng `ufw` hoặc `iptables` ngay trên máy: mở 80 và 443 cho mọi người, mở 22 cho IP nhà mình, còn lại đóng hết. Trên AWS bạn vẫn có thể làm vậy, nhưng gần như không ai làm. AWS cho bạn hai lớp firewall nằm **ngoài** máy:

- **Security Group (SG)** bọc quanh từng máy (chính xác hơn: từng card mạng).
- **Network ACL (NACL)** chắn ở mép mỗi subnet.

Với todo API, câu hỏi thực tế là: "Máy app trong subnet private chỉ được nhận request từ máy web, cổng 8080, không ai khác". Bài này trả lời câu đó bằng cả hai lớp, rồi cố tình làm hỏng từng lớp để bạn thấy lỗi trông thế nào.

> **Trong bài này**
> - Bạn sẽ làm được: tạo Security Group cho web và app, trong đó app chỉ nhận traffic từ **máy mang SG của web** (không cần biết IP); tạo NACL cho subnet private với rule đúng cả hai chiều; giải thích **stateful** và **stateless** bằng thí nghiệm; đọc lỗi `timeout` và `refused` để biết lớp nào đang chặn.
> - Lab: 60 phút. Chi phí: khoảng **0,02 USD** (hai EC2 `t4g.nano` trong một giờ, một IPv4 public). SG và NACL miễn phí.
> - Đề thi SAA-C03: D1 (thiết kế kiến trúc an toàn). Gần như đề nào cũng có vài câu "SG hay NACL", "chặn một IP", "cổng tạm", "tầng web chỉ cho tầng app gọi".

> **Thuật ngữ trong bài**
> - **Rule**: một dòng luật "cho phép (hoặc chặn) giao thức X, cổng Y, từ/tới địa chỉ Z".
> - **Inbound / Outbound**: chiều vào / chiều ra so với máy (SG) hoặc subnet (NACL).
> - **Stateful**: firewall **nhớ kết nối**. Request đã được cho vào thì gói trả lời tự được cho ra, không cần rule.
> - **Stateless**: firewall **không nhớ gì**. Mỗi gói tin được xét riêng, kể cả gói trả lời.
> - **Cổng tạm (ephemeral port)**: cổng ngẫu nhiên phía client mở ra cho một kết nối, ví dụ `43512`. Server trả lời về cổng này.
> - **ENI** (Elastic Network Interface): card mạng ảo. SG gắn vào ENI. EC2, RDS, Lambda trong VPC, ALB, Interface endpoint đều có ENI.

#### 1. Hai lớp firewall trong VPC

##### 1.1. Một gói tin đi qua những đâu

Máy web `10.0.0.81` ở subnet public gọi máy app `10.0.10.42:8080` ở subnet private. Gói request và gói trả lời đi qua tám điểm kiểm tra:

![Sơ đồ request từ EC2 web 10.0.0.81 tới EC2 app 10.0.10.42 cổng 8080: (1) SG web outbound, (2) NACL subnet public outbound, (3) NACL subnet private inbound, (4) SG app inbound. Reply đi ngược lại: (5) SG app tự cho ra vì stateful, (6) NACL private outbound phải có rule cho TCP 1024-65535, (7) NACL public inbound, (8) SG web tự cho vào. Cùng subnet thì không qua NACL. NACL không chặn DNS 10.0.0.2, metadata 169.254.169.254 và NTP của AWS]({{ site.baseurl }}/assets/images/post_233/sg-nacl-path.svg)

Đọc sơ đồ theo cách này:

- Gói tin **rời khỏi máy** thì qua SG của máy đó (chiều outbound), **rời khỏi subnet** thì qua NACL của subnet đó (chiều outbound).
- Gói tin **vào subnet** thì qua NACL (inbound), **vào máy** thì qua SG (inbound).
- Chỉ cần một điểm chặn là gói tin bị bỏ. Không có thông báo lỗi nào gửi về, client chỉ thấy **timeout**.

##### 1.2. So sánh Security Group và NACL

| | Security Group | Network ACL |
|---|---|---|
| Gắn vào đâu | ENI (máy, DB, load balancer...) | Subnet |
| Số lượng gắn được | Một ENI có **tối đa 5 SG** (mặc định) | Một subnet có **đúng 1 NACL** |
| Ghi nhớ kết nối | **Stateful**: trả lời tự đi qua | **Stateless**: trả lời cũng phải có rule |
| Loại rule | Chỉ **allow** | **Allow** và **deny** |
| Cách xét | Xét **tất cả** rule, chỉ cần một rule khớp là cho qua | Xét **theo số thứ tự từ nhỏ đến lớn**, rule đầu tiên khớp quyết định |
| Nguồn/đích của rule | CIDR, **Security Group khác**, prefix list | Chỉ CIDR |
| Mặc định khi tạo mới | Inbound: không có rule (chặn hết). Outbound: cho hết | NACL mặc định của VPC: cho hết hai chiều. NACL bạn tạo thêm: **chặn hết** hai chiều |
| Giới hạn mặc định | 60 rule inbound + 60 rule outbound mỗi SG | 20 rule mỗi chiều (tăng được tới 40) |
| Dùng hằng ngày | **Có**, mọi tài nguyên đều cần | Thường để mặc định. Dùng khi cần **chặn** một IP/dải IP, hoặc có yêu cầu kiểm soát ở cấp subnet |

Tóm lại một câu: **Security Group là lớp bạn cấu hình cho từng ứng dụng; NACL là lớp rào thô ở cấp subnet.** Hầu hết hệ thống chỉ cần SG làm đúng.

#### 2. Security Group

##### 2.1. Một rule có những trường nào

Đây là form sửa inbound rule của `todo-app-sg` trên console:

![Form Edit inbound rules của todo-app-sg: Security group rule ID sgr-..., Type Custom TCP, Protocol TCP (không sửa được), Port range 8080, Source type Custom, Source là sg-01174d45145e519bd, Description from web tier]({{ site.baseurl }}/assets/images/post_233/console-02-edit-inbound.jpg)

| Trường | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Security group rule ID** | ID của rule, dạng `sgr-...`. AWS tự sinh | (tự sinh) | Dùng khi xoá hoặc sửa đúng một rule bằng CLI/Terraform |
| **Type** | Mẫu có sẵn: SSH (22), HTTP (80), HTTPS (443), MySQL/Aurora (3306), PostgreSQL (5432), Custom TCP, Custom UDP, All ICMP, All traffic... Chọn mẫu thì Protocol và Port range tự điền | `Custom TCP` (cổng 8080 không có mẫu) | Chọn đúng mẫu cho dễ đọc. Tránh `All traffic` ở inbound |
| **Protocol** | TCP, UDP, ICMP, hoặc **All** (`-1` trong CLI). Đi theo Type | TCP | UDP cho DNS tự host, game, VoIP. ICMP nếu muốn `ping` được |
| **Port range** | Một cổng (`8080`) hoặc một dải (`8000-8100`) | `8080` | Mở đúng cổng ứng dụng nghe. Không mở dải lớn "cho tiện" |
| **Source type** (inbound) / **Destination type** (outbound) | Cách chọn nguồn: `Custom`, `Anywhere-IPv4` (`0.0.0.0/0`), `Anywhere-IPv6` (`::/0`), `My IP` | `Custom` | `My IP` khi mở cổng cho laptop của bạn. `Anywhere` chỉ cho load balancer public |
| **Source / Destination** | Một trong ba thứ: **CIDR** (`203.0.113.25/32`, `10.0.0.0/16`), **ID của Security Group khác** (`sg-...`), hoặc **prefix list** (`pl-...`) | ID của `todo-web-sg` | Xem 2.2. Prefix list dùng khi nguồn là dịch vụ AWS (ví dụ CloudFront) hoặc danh sách IP văn phòng bạn tự quản |
| **Description** | Ghi chú cho người đọc, tối đa 255 ký tự, chữ không dấu | `from web tier` | Luôn điền. Sáu tháng sau bạn sẽ không nhớ vì sao cổng này được mở |

Ô **Source type** có bốn lựa chọn:

![Danh sách Source type: Custom, Anywhere-IPv4, Anywhere-IPv6, My IP]({{ site.baseurl }}/assets/images/post_233/console-03-source-type.jpg)

`Anywhere-IPv4` chỉ là cách điền nhanh `0.0.0.0/0`. `My IP` điền IP public hiện tại của bạn kèm `/32`. Lưu ý: IP nhà bạn có thể đổi sau mỗi lần modem khởi động lại, khi đó rule `My IP` cũ hết tác dụng.

##### 2.2. Nguồn là một Security Group: cách AWS khuyên dùng

Gõ vào ô Source, console gợi ý cả CIDR lẫn các Security Group trong VPC:

![Ô Source khi gõ "todo": danh sách gợi ý các Security Group như todo-web-sg, todo-app-sg]({{ site.baseurl }}/assets/images/post_233/console-04-source-sg-search.jpg)

Rule "TCP 8080 từ `sg-01174...` (todo-web-sg)" nghĩa là: **mọi ENI đang gắn `todo-web-sg` được gọi cổng 8080**. AWS so khớp theo IP private của các ENI đó.

Vì sao nên dùng cách này thay cho CIDR `10.0.0.0/24`:

- **Không phụ thuộc IP.** Auto Scaling thêm 10 máy web mới với IP bất kỳ: chúng mang `todo-web-sg` nên tự được phép. Không phải sửa rule.
- **Hẹp hơn subnet.** CIDR `10.0.0.0/24` cho phép mọi thứ trong subnet public, kể cả NAT Gateway hay một máy lạ ai đó tạo nhầm. Nguồn là SG thì chỉ đúng máy web.
- **Đọc được ý định.** "app nhận từ web" rõ hơn "app nhận từ 10.0.0.0/24".

Kiến trúc ba tầng chuẩn mà bạn sẽ dựng lại ở các bài sau:

| Security Group | Inbound | Gắn vào |
|---|---|---|
| `alb-sg` | TCP 443 từ `0.0.0.0/0` | Application Load Balancer (Bài 16) |
| `app-sg` | TCP 8080 từ **`alb-sg`** | EC2 / ECS chạy todo API |
| `db-sg` | TCP 5432 từ **`app-sg`** | RDS PostgreSQL (Bài 29) |

Không tầng nào có rule chứa IP cụ thể, trừ cửa vào ngoài cùng.

Hai điều cần nhớ:

- Rule tham chiếu SG chỉ khớp với traffic đi bằng **IP private**. Nếu máy web gọi app qua **IP public** của app, gói tin đi vòng qua Internet Gateway và rule không khớp.
- SG chỉ tham chiếu được SG trong **cùng VPC**, hoặc VPC đã **peering** cùng region (Bài 11).

##### 2.3. Stateful: rule outbound không cần cho gói trả lời

Sau khi xoá rule outbound mặc định của `todo-app-sg`, trang chi tiết ghi **0 Permission entries** ở outbound:

![Chi tiết todo-app-sg: Inbound rules count 1 Permission entry, Outbound rules count 0 Permission entries, VPC vpc-03bee699b4f3f2d20]({{ site.baseurl }}/assets/images/post_233/console-01-app-sg-details.jpg)

Máy app vẫn trả lời máy web bình thường (phần 6.3 có log). Vì SG là **stateful**: khi một kết nối được rule inbound cho vào, SG ghi nhớ kết nối đó và cho mọi gói trả lời đi ra, bất kể rule outbound.

Ngược lại, rule outbound chỉ quyết định **máy này được chủ động mở kết nối đi đâu**. Xoá hết outbound của app nghĩa là app không tự gọi ra ngoài được (không `pip install`, không gọi API thanh toán), nhưng vẫn phục vụ request bình thường.

| Bạn muốn | Cần rule |
|---|---|
| Người khác gọi vào máy này | **Inbound** của SG máy này |
| Máy này trả lời họ | Không cần gì (stateful) |
| Máy này chủ động gọi ra (API, DB, S3...) | **Outbound** của SG máy này, **và** inbound của SG bên kia |

##### 2.4. SG mặc định, SG mới và các giới hạn

| | Inbound | Outbound |
|---|---|---|
| SG `default` của VPC (tự có, không xoá được) | Cho phép từ **chính nó** (các máy cùng mang SG `default` gọi nhau được) | Cho phép tất cả |
| SG mới bạn tạo | **Không có rule** = chặn hết | Cho phép tất cả `0.0.0.0/0` |

Tránh dùng SG `default` cho ứng dụng thật: các máy không liên quan vô tình mang cùng SG sẽ gọi được nhau. Mỗi ứng dụng một SG có tên rõ ràng.

Các giới hạn hay gặp:

| Giới hạn | Mặc định | Ghi chú |
|---|---|---|
| Rule inbound mỗi SG | 60 | Outbound cũng 60, tính riêng. Tăng được qua Service Quotas |
| SG mỗi ENI | 5 | Tăng được tới 16. Tích (rule × SG) không quá 1000 |
| SG mỗi region | 2500 | |
| Xoá SG | Không xoá được khi còn gắn vào ENI **hoặc** đang được rule của SG khác tham chiếu | Lỗi `DependencyViolation`. Xoá `app-sg` (có rule trỏ tới `web-sg`) trước, rồi mới xoá `web-sg` |

Sửa rule có hiệu lực ngay, không cần reboot máy.

#### 3. Network ACL

##### 3.1. Một rule có những trường nào

NACL `todo-private-nacl` gắn vào subnet `todo-private-a`, inbound có hai dòng:

![Chi tiết NACL acl-06e8150e3fe1ec221: Associated with todo-private-a, Default No. Inbound rules: 100 HTTP* (8080) TCP (6) 8080 10.0.0.0/24 Allow; * All traffic All All 0.0.0.0/0 Deny]({{ site.baseurl }}/assets/images/post_233/console-05-nacl-inbound.jpg)

Form sửa rule:

![Form Edit inbound rules của NACL: Rule number 100, Type HTTP* (8080), Protocol TCP (6), Port range 8080, Source 10.0.0.0/24, Allow/Deny Allow. Rule 2 là dấu * All traffic không sửa được]({{ site.baseurl }}/assets/images/post_233/console-07-nacl-edit-inbound.jpg)

| Trường | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Rule number** | Số từ 1 đến 32766. **Số nhỏ được xét trước.** Rule đầu tiên khớp quyết định, các rule sau bỏ qua | `100` | Đánh số cách nhau 10 hoặc 100 để còn chỗ chèn rule deny phía trước |
| **Type** | Mẫu có sẵn giống SG. Console gọi cổng 8080 là `HTTP* (8080)` | `HTTP* (8080)` hoặc `Custom TCP` | |
| **Protocol** | TCP (6), UDP (17), ICMP (1), All (-1), hoặc số protocol bất kỳ | TCP | |
| **Port range** | Một cổng hoặc một dải | Inbound `8080`. Outbound `1024-65535` | Outbound cho gói trả lời phải là **dải cổng tạm** (3.3) |
| **Source** (inbound) / **Destination** (outbound) | **Chỉ CIDR**. Không có lựa chọn Security Group | `10.0.0.0/24` (subnet public) | |
| **Allow/Deny** | Cho qua hoặc chặn | Allow | Deny khi cần chặn một IP hay một dải cụ thể. SG không làm được việc này |
| Dòng `*` | Rule cuối cùng, **chặn tất cả**, không sửa không xoá được | | Nó là lý do NACL mới tạo chặn hết |

Một subnet luôn gắn **đúng một** NACL. Subnet mới tạo tự gắn vào NACL mặc định của VPC. Muốn đổi thì vào **Subnet associations** của NACL mới, chọn subnet; subnet tự rời NACL cũ.

##### 3.2. Thứ tự rule: số nhỏ thắng

Trong lab, inbound của NACL private có ba rule:

| Rule # | Protocol | Port | Source | Action |
|---|---|---|---|---|
| 90 | TCP | 8080 | `10.0.0.81/32` | **Deny** |
| 100 | TCP | 8080 | `10.0.0.0/24` | Allow |
| `*` | All | All | `0.0.0.0/0` | Deny |

Máy web `10.0.0.81` gọi cổng 8080: rule 90 khớp trước, **bị chặn**, dù rule 100 cho phép cả dải. Máy khác trong `10.0.0.0/24` không khớp rule 90, xuống rule 100, được cho qua.

Nếu đổi số rule deny thành 110, nó **không bao giờ có tác dụng**: rule 100 đã cho qua trước. Đây là lỗi hay gặp nhất với NACL.

##### 3.3. Cổng tạm: lý do NACL cần rule outbound 1024-65535

Khi máy web gọi `10.0.10.42:8080`, gói request có:

- Nguồn: `10.0.0.81`, cổng **ngẫu nhiên** do hệ điều hành chọn, ví dụ `43512`.
- Đích: `10.0.10.42`, cổng `8080`.

Gói trả lời đảo ngược: nguồn `10.0.10.42:8080`, đích `10.0.0.81:43512`. NACL stateless nên xét gói trả lời như một gói hoàn toàn mới, theo **cổng đích** `43512`. Rule outbound phải cho dải chứa cổng đó.

Mỗi loại client chọn cổng tạm trong một dải khác nhau:

| Client | Dải cổng tạm |
|---|---|
| Linux (gồm Amazon Linux) | 32768–60999 |
| Windows Server 2008 trở lên | 49152–65535 |
| NAT Gateway, Elastic Load Balancing, Lambda | 1024–65535 |

AWS khuyên dùng **1024–65535** để bao hết. Quy tắc dễ nhớ:

| NACL của | Inbound | Outbound |
|---|---|---|
| Subnet có **server** (nghe cổng 8080) | TCP 8080 từ client | TCP **1024–65535** về client |
| Subnet có **client** (gọi ra ngoài) | TCP **1024–65535** từ server | TCP 8080 tới server |

Trong lab, subnet public dùng NACL mặc định (cho hết), nên chỉ phải lo hai dòng ở NACL private.

##### 3.4. Những gì NACL không chặn

- Traffic **giữa hai máy trong cùng subnet**: gói tin không rời subnet nên không qua NACL.
- Traffic tới các dịch vụ nội bộ của AWS: DNS của VPC (`10.0.0.2`, tức địa chỉ VPC + 2), metadata (`169.254.169.254`), Amazon Time Sync (`169.254.169.123`), DHCP.

##### 3.5. Khi nào nên dùng NACL

| Tình huống | Dùng |
|---|---|
| Ứng dụng X chỉ nhận traffic từ ứng dụng Y | **SG** tham chiếu SG |
| Chặn một IP đang tấn công | **NACL** rule deny số nhỏ (hoặc AWS WAF nếu đi qua ALB/CloudFront) |
| Quy định công ty: subnet DB không bao giờ được nói chuyện với subnet public | **NACL** như lớp rào thứ hai, cộng SG |
| Không có yêu cầu đặc biệt | Để NACL mặc định, làm SG cho đúng |

NACL dễ gây lỗi khó tìm. Bài này tạo NACL riêng để bạn hiểu cách nó hoạt động. Các bài sau dùng NACL mặc định.

#### 4. Timeout hay refused: đọc lỗi để biết lớp nào chặn

Hai lỗi `curl` dưới đây đều gọi `10.0.10.42`, nhưng ý nghĩa khác hẳn:

```
curl: (28) Connection timed out after 5002 milliseconds
```

```
curl: (7) Failed to connect to 10.0.10.42:8081 after 0 ms: Could not connect to server
```

| Lỗi | Chuyện gì xảy ra | Nguyên nhân thường gặp | Kiểm tra |
|---|---|---|---|
| **Timeout** (exit 28) | Gói tin bị **bỏ âm thầm**, không ai trả lời | SG thiếu rule inbound; NACL thiếu rule một chiều; route table thiếu đường; firewall trong máy | SG của đích, NACL hai subnet (cả hai chiều), route table. Bài 11 có Flow Logs để thấy gói bị `REJECT` |
| **Refused** (exit 7, "Could not connect", "Connection refused") | Gói tin **tới được máy**, máy trả lời "không ai nghe cổng này" (gói TCP RST) | Ứng dụng chưa chạy, chạy sai cổng, hoặc chỉ nghe `127.0.0.1` | Vào máy: `ss -ltnp` xem tiến trình nào nghe cổng nào |

Nói ngắn gọn: **timeout là lỗi mạng, refused là lỗi ứng dụng**. Gặp refused thì đừng sửa SG nữa.

#### 5. Lab bằng console

Chuẩn bị: VPC `todo-vpc` từ Bài 8, hai EC2 `t4g.nano` Amazon Linux 2023:

- `todo-web` ở `todo-public-a`, có IP public, chạy web server cổng 80. Gắn instance profile `todo-netlab-ec2` (Bài 9) để chạy lệnh qua SSM.
- `todo-app` ở `todo-private-a`, chạy một server giả cổng 8080 trả về `todo-api on <hostname>`.

User data của app (web giống vậy, cổng 80):

```bash
#!/bin/bash
mkdir -p /srv/app && cd /srv/app
echo "todo-api on $(hostname)" > index.html
nohup python3 -m http.server 8080 >/var/log/app.log 2>&1 &
```

Phần tạo EC2 chi tiết nằm ở Bài 12. Ở đây chỉ cần chọn đúng subnet và Security Group.

##### 5.1. Tạo hai Security Group

Vào **EC2 → Security Groups → Create security group**:

| Trường | `todo-web-sg` | `todo-app-sg` |
|---|---|---|
| Security group name | `todo-web-sg` | `todo-app-sg` |
| Description | `Web tier: HTTP from my IP` | `App tier: 8080 from web tier only` |
| VPC | `todo-vpc` | `todo-vpc` |
| Inbound rules | HTTP, port 80, Source type `My IP`, description `my laptop` | Custom TCP, port 8080, Source type `Custom`, gõ `todo` rồi chọn `todo-web-sg`, description `from web tier` |
| Outbound rules | Giữ mặc định (All traffic `0.0.0.0/0`) | Giữ mặc định, sẽ xoá ở bước thử |

Tên và Description của SG **không sửa được** sau khi tạo (phải tạo SG mới). Description chỉ nhận chữ cái không dấu, số, khoảng trắng và một số ký tự như `._-:/()#,@[]+=&;{}!$*`, nên đừng gõ tiếng Việt có dấu.

Tạo `todo-web-sg` trước, vì `todo-app-sg` cần chọn nó làm nguồn.

##### 5.2. Thử kết nối

- Từ laptop, mở `http://<IP public của todo-web>` sẽ thấy `web on ip-10-0-0-81...`.
- Từ máy web (qua Session Manager, hoặc **Systems Manager → Run Command**), chạy `curl -m 5 http://10.0.10.42:8080/` sẽ thấy `todo-api on ip-10-0-10-42...`.

Thí nghiệm stateful: vào `todo-app-sg` → tab **Outbound rules** → **Edit outbound rules** → **Delete** rule duy nhất → **Save rules**. Gọi lại từ máy web: vẫn chạy. Trang chi tiết ghi `Outbound rules count: 0 Permission entries` như ảnh ở phần 2.3.

Xoá rule inbound 8080: lệnh `curl` từ máy web treo 5 giây rồi báo timeout. Thêm lại rule là chạy lại ngay.

##### 5.3. Tạo NACL cho subnet private

1. **VPC → Network ACLs → Create network ACL**. Name `todo-private-nacl`, VPC `todo-vpc`. NACL mới có inbound và outbound chỉ một dòng `*` Deny.
2. Tab **Subnet associations → Edit subnet associations**, chọn `todo-private-a`, **Save**. Ngay lúc này `curl` từ máy web bị timeout: subnet private đã bị chặn hết.
3. Tab **Inbound rules → Edit inbound rules → Add new rule**: Rule number `100`, Type `Custom TCP`, Port range `8080`, Source `10.0.0.0/24`, Allow. **Save**. Gọi lại: **vẫn timeout**. Request đã vào được, nhưng gói trả lời bị chặn ở chiều ra.
4. Tab **Outbound rules → Edit outbound rules**: Rule number `100`, Type `Custom TCP`, Port range `1024-65535`, Destination `10.0.0.0/24`, Allow. **Save**. Gọi lại: chạy.

Kết quả outbound:

![Outbound rules của todo-private-nacl: 100 Custom TCP TCP (6) 1024-65535 đích 10.0.0.0/24 Allow; * All traffic Deny]({{ site.baseurl }}/assets/images/post_233/console-06-nacl-outbound.jpg)

So với SG ở bước 5.2: SG không cần rule outbound nào vẫn trả lời được. NACL thì bắt buộc phải có.

5. Thử thứ tự rule: thêm inbound rule `90`, TCP 8080, Source `10.0.0.81/32`, **Deny**. Gọi lại: timeout. Xoá rule 90: chạy lại.

#### 6. Làm bằng CLI

Toàn bộ phần này chạy trên laptop với profile SSO từ Bài 3:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
PRI_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-private-a --query "Subnets[0].SubnetId" --output text)
MYIP=$(curl -s https://checkip.amazonaws.com)
```

Để chạy lệnh trên máy web mà không cần SSH, tôi dùng
 một script nhỏ `run.sh` gọi SSM Run Command:

<details markdown="1">
<summary><code>run.sh</code>: chạy lệnh trên EC2 qua SSM và in kết quả</summary>

```bash
#!/bin/bash
# run.sh <instance-id> <lệnh>
INST=$1; shift
CMDS=$(python3 -c 'import json,sys;print(json.dumps({"commands":sys.argv[1:]}))' "$@")
CID=$(aws ssm send-command --instance-ids $INST --document-name AWS-RunShellScript \
  --parameters "$CMDS" --query Command.CommandId --output text)
for k in $(seq 1 40); do
  st=$(aws ssm get-command-invocation --command-id $CID --instance-id $INST --query Status --output text 2>/dev/null)
  case $st in Success|Failed|TimedOut|Cancelled) break;; esac
  sleep 3
done
aws ssm get-command-invocation --command-id $CID --instance-id $INST \
  --query '[StandardOutputContent,StandardErrorContent]' --output text
```
</details>

##### 6.1. Tạo Security Group và rule

```bash
WEB_SG=$(aws ec2 create-security-group --group-name todo-web-sg \
  --description "Web tier: HTTP from my IP" --vpc-id $VPC \
  --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=todo-web-sg},{Key=Project,Value=aws-lab}]" \
  --query GroupId --output text)

APP_SG=$(aws ec2 create-security-group --group-name todo-app-sg \
  --description "App tier: 8080 from web tier only" --vpc-id $VPC \
  --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=todo-app-sg},{Key=Project,Value=aws-lab}]" \
  --query GroupId --output text)
```

Rule cho web: nguồn là CIDR (IP laptop).

```bash
aws ec2 authorize-security-group-ingress --group-id $WEB_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=$MYIP/32,Description=my laptop}]"
```

Rule cho app: nguồn là **Security Group** (`UserIdGroupPairs`).

```bash
aws ec2 authorize-security-group-ingress --group-id $APP_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8080,ToPort=8080,UserIdGroupPairs=[{GroupId=$WEB_SG,Description=from web tier}]"
```

<details markdown="1">
<summary>Output (rút gọn bằng <code>--query</code>)</summary>

```json
{
    "RuleId": "sgr-022869803428d74d0",
    "Egress": false,
    "Proto": "tcp",
    "From": 80,
    "To": 80,
    "Cidr": "203.0.113.25/32",
    "Desc": "my laptop"
}
{
    "RuleId": "sgr-0b3c02c449857b707",
    "Egress": false,
    "Proto": "tcp",
    "From": 8080,
    "To": 8080,
    "SourceSG": "sg-01174d45145e519bd",
    "Desc": "from web tier"
}
```
</details>

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--group-name` | Tên SG, duy nhất trong VPC | `todo-web-sg` | |
| `--description` | Bắt buộc, chữ không dấu, không sửa được | Mô tả ngắn | |
| `--ip-permissions IpProtocol=` | `tcp`, `udp`, `icmp`, hoặc `-1` (tất cả) | `tcp` | |
| `FromPort`, `ToPort` | Dải cổng. Một cổng thì hai số bằng nhau. Với `-1` thì bỏ qua | 80 / 8080 | |
| `IpRanges=[{CidrIp=...}]` | Nguồn là dải IPv4. IPv6 dùng `Ipv6Ranges=[{CidrIpv6=...}]` | `$MYIP/32` | |
| `UserIdGroupPairs=[{GroupId=...}]` | Nguồn là Security Group | `$WEB_SG` | |
| `PrefixListIds=[{PrefixListId=...}]` | Nguồn là prefix list | (không dùng) | Mở cho CloudFront: `com.amazonaws.global.cloudfront.origin-facing` |

Cách viết ngắn `--protocol tcp --port 8080 --source-group $WEB_SG` (hoặc `--cidr`) cũng chạy, nhưng không gắn được Description.

Xem toàn bộ rule của app:

```bash
aws ec2 describe-security-group-rules --filters Name=group-id,Values=$APP_SG --output table \
  --query "SecurityGroupRules[].{Id:SecurityGroupRuleId,Egress:IsEgress,Proto:IpProtocol,From:FromPort,To:ToPort,Cidr:CidrIpv4,SourceSG:ReferencedGroupInfo.GroupId}"
```

```
---------------------------------------------------------------------------------------------------
|                                   DescribeSecurityGroupRules                                    |
+-----------+---------+-------+-------------------------+--------+-----------------------+--------+
|   Cidr    | Egress  | From  |           Id            | Proto  |       SourceSG        |  To    |
+-----------+---------+-------+-------------------------+--------+-----------------------+--------+
|  0.0.0.0/0|  True   |  -1   |  sgr-0633397ae1efceb40  |  -1    |  None                 |  -1    |
|  None     |  False  |  8080 |  sgr-0b3c02c449857b707  |  tcp   |  sg-01174d45145e519bd |  8080  |
+-----------+---------+-------+-------------------------+--------+-----------------------+--------+
```

Dòng đầu (`Egress True`, `-1`, `0.0.0.0/0`) là rule outbound "cho hết" mà AWS tự thêm khi tạo SG.

##### 6.2. Hai máy thử

<details markdown="1">
<summary>Tạo <code>todo-web</code> và <code>todo-app</code></summary>

```bash
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)

WEB=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.nano \
  --subnet-id $PUB_A --security-group-ids $WEB_SG \
  --iam-instance-profile Name=todo-netlab-ec2 --metadata-options HttpTokens=required \
  --user-data file://web-userdata.sh \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-web},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)

APP=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.nano \
  --subnet-id $PRI_A --security-group-ids $APP_SG \
  --metadata-options HttpTokens=required \
  --user-data file://app-userdata.sh \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-app},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)

aws ec2 wait instance-running --instance-ids $WEB $APP
WEB_PIP=$(aws ec2 describe-instances --instance-ids $WEB --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
APP_IP=$(aws ec2 describe-instances --instance-ids $APP --query "Reservations[0].Instances[0].PrivateIpAddress" --output text)
```

`todo-public-a` đã bật tự gán IP public (Bài 8), nên máy web có IP public và tự ra Internet để nói chuyện với SSM. Máy app không cần SSM vì ta chỉ chạy lệnh trên máy web.

</details>

```bash
curl -m 5 http://$WEB_PIP/          # từ laptop
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
web on ip-10-0-0-81.ap-southeast-1.compute.internal
todo-api on ip-10-0-10-42.ap-southeast-1.compute.internal
```

Cả hai lớp đều thông: laptop vào được web, web gọi được app.

##### 6.3. Thí nghiệm stateful

Xoá rule outbound duy nhất của app:

```bash
aws ec2 revoke-security-group-egress --group-id $APP_SG --security-group-rule-ids sgr-0633397ae1efceb40
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
true
todo-api on ip-10-0-10-42.ap-southeast-1.compute.internal
```

App **không có rule outbound nào** mà vẫn trả lời được. SG nhớ kết nối đã được inbound cho vào.

Gọi một cổng không có trong rule:

```bash
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8081/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

Xoá rule inbound 8080, rồi thêm lại:

```bash
aws ec2 revoke-security-group-ingress --group-id $APP_SG --security-group-rule-ids sgr-0b3c02c449857b707
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

```bash
aws ec2 authorize-security-group-ingress --group-id $APP_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8080,ToPort=8080,UserIdGroupPairs=[{GroupId=$WEB_SG,Description=from web tier}]"
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
todo-api on ip-10-0-10-42.ap-southeast-1.compute.internal
```

Thay đổi có hiệu lực ngay trong vài giây, không cần khởi động lại gì.

##### 6.4. Thí nghiệm stateless với NACL

So sánh NACL mặc định của VPC và một NACL mới tạo:

```bash
aws ec2 describe-network-acls --filters Name=vpc-id,Values=$VPC Name=default,Values=true --output table \
  --query "NetworkAcls[0].Entries[].{Rule:RuleNumber,Egress:Egress,Proto:Protocol,Action:RuleAction,Cidr:CidrBlock,Ports:join('-',[to_string(PortRange.From||\`0\`),to_string(PortRange.To||\`65535\`)])}"
```

```
----------------------------------------------------------------
|                      DescribeNetworkAcls                     |
+--------+------------+---------+----------+---------+---------+
| Action |   Cidr     | Egress  |  Ports   |  Proto  |  Rule   |
+--------+------------+---------+----------+---------+---------+
|  allow |  0.0.0.0/0 |  True   |  0-65535 |  -1     |  100    |
|  deny  |  0.0.0.0/0 |  True   |  0-65535 |  -1     |  32767  |
|  allow |  0.0.0.0/0 |  False  |  0-65535 |  -1     |  100    |
|  deny  |  0.0.0.0/0 |  False  |  0-65535 |  -1     |  32767  |
+--------+------------+---------+----------+---------+---------+
```

```bash
NACL=$(aws ec2 create-network-acl --vpc-id $VPC \
  --tag-specifications "ResourceType=network-acl,Tags=[{Key=Name,Value=todo-private-nacl},{Key=Project,Value=aws-lab}]" \
  --query NetworkAcl.NetworkAclId --output text)
```

```
----------------------------------------------------------------
|                      DescribeNetworkAcls                     |
+--------+------------+---------+----------+---------+---------+
| Action |   Cidr     | Egress  |  Ports   |  Proto  |  Rule   |
+--------+------------+---------+----------+---------+---------+
|  deny  |  0.0.0.0/0 |  True   |  0-65535 |  -1     |  32767  |
|  deny  |  0.0.0.0/0 |  False  |  0-65535 |  -1     |  32767  |
+--------+------------+---------+----------+---------+---------+
```

Mặc định: rule 100 cho hết, rồi rule 32767 (dấu `*` trên console) chặn hết. NACL mới: chỉ có dòng chặn.

Gắn NACL mới vào `todo-private-a`. CLI không có lệnh "gắn"; bạn **thay** association hiện có của subnet:

```bash
ASSOC=$(aws ec2 describe-network-acls --filters Name=association.subnet-id,Values=$PRI_A \
  --query "NetworkAcls[0].Associations[?SubnetId==\`$PRI_A\`].NetworkAclAssociationId" --output text)
aws ec2 replace-network-acl-association --association-id $ASSOC --network-acl-id $NACL
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
aclassoc-0ef8998a03f65d2eb
curl: (28) Connection timed out after 5002 milliseconds
```

Mở chiều vào cho cổng 8080:

```bash
aws ec2 create-network-acl-entry --network-acl-id $NACL --ingress --rule-number 100 \
  --protocol tcp --port-range From=8080,To=8080 --cidr-block 10.0.0.0/24 --rule-action allow
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

**Vẫn timeout.** Request vào được tới app, app trả lời, nhưng gói trả lời (đích `10.0.0.81:4xxxx`) bị dòng `*` ở chiều ra chặn. Mở chiều ra cho cổng tạm:

```bash
aws ec2 create-network-acl-entry --network-acl-id $NACL --egress --rule-number 100 \
  --protocol tcp --port-range From=1024,To=65535 --cidr-block 10.0.0.0/24 --rule-action allow
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
todo-api on ip-10-0-10-42.ap-southeast-1.compute.internal
```

Đây là khác biệt cốt lõi: SG ở phần 6.3 không cần rule outbound; NACL bắt buộc phải có.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--ingress` / `--egress` | Chiều của rule | Cả hai | |
| `--rule-number` | 1–32766, nhỏ xét trước. Mỗi chiều không được trùng số | 100 | Chừa khoảng trống để chèn rule sau |
| `--protocol` | `tcp`, `udp`, `icmp`, `-1`, hoặc số (`6` = TCP) | `tcp` | `-1` thì không cần `--port-range` |
| `--port-range From=,To=` | Dải cổng | 8080 / 1024–65535 | |
| `--cidr-block` | Nguồn (ingress) hoặc đích (egress). IPv6 dùng `--ipv6-cidr-block` | `10.0.0.0/24` | |
| `--rule-action` | `allow` hoặc `deny` | `allow` | |

Thử thứ tự rule: thêm rule **90 deny** riêng cho máy web.

```bash
aws ec2 create-network-acl-entry --network-acl-id $NACL --ingress --rule-number 90 \
  --protocol tcp --port-range From=8080,To=8080 --cidr-block 10.0.0.81/32 --rule-action deny
```

```
----------------------------------------------------------------------
|                         DescribeNetworkAcls                        |
+--------+---------------+---------+-------------+---------+---------+
| Action |     Cidr      | Egress  |    Ports    |  Proto  |  Rule   |
+--------+---------------+---------+-------------+---------+---------+
|  allow |  10.0.0.0/24  |  True   |  1024-65535 |  6      |  100    |
|  deny  |  0.0.0.0/0    |  True   |  0-65535    |  -1     |  32767  |
|  deny  |  10.0.0.81/32 |  False  |  8080-8080  |  6      |  90     |
|  allow |  10.0.0.0/24  |  False  |  8080-8080  |  6      |  100    |
|  deny  |  0.0.0.0/0    |  False  |  0-65535    |  -1     |  32767  |
+--------+---------------+---------+-------------+---------+---------+
```

```bash
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

Rule 90 khớp trước rule 100, máy web bị chặn. Xoá rule 90 là thông lại:

```bash
aws ec2 delete-network-acl-entry --network-acl-id $NACL --ingress --rule-number 90
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8080/'
```

```
todo-api on ip-10-0-10-42.ap-southeast-1.compute.internal
```

##### 6.5. Timeout thành refused

Cổng 8081 không có chương trình nào nghe. Mở nó ở NACL trước:

```bash
aws ec2 create-network-acl-entry --network-acl-id $NACL --ingress --rule-number 110 \
  --protocol tcp --port-range From=8081,To=8081 --cidr-block 10.0.0.0/24 --rule-action allow
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8081/'
```

```
curl: (28) Connection timed out after 5002 milliseconds
```

Vẫn timeout, vì SG của app chưa cho 8081. Mở nốt ở SG:

```bash
aws ec2 authorize-security-group-ingress --group-id $APP_SG --protocol tcp --port 8081 --source-group $WEB_SG
./run.sh $WEB 'curl -sS -m 5 http://10.0.10.42:8081/'
```

```
curl: (7) Failed to connect to 10.0.10.42:8081 after 0 ms: Could not connect to server
```

Lỗi đổi từ **timeout** (5 giây) sang **refused** (0 ms). Gói tin đã qua cả NACL và SG, tới được máy app, và hệ điều hành trả lời "không ai nghe cổng 8081". Lúc này firewall đã đúng; vấn đề nằm ở ứng dụng.

##### 6.6. Dọn phần CLI

Thứ tự quan trọng: trả subnet về NACL mặc định trước khi xoá NACL; terminate máy trước khi xoá SG; xoá `todo-app-sg` (có rule trỏ tới web) trước `todo-web-sg`.

```bash
ASSOC=$(aws ec2 describe-network-acls --filters Name=association.subnet-id,Values=$PRI_A \
  --query "NetworkAcls[0].Associations[?SubnetId==\`$PRI_A\`].NetworkAclAssociationId" --output text)
DEF_NACL=$(aws ec2 describe-network-acls --filters Name=vpc-id,Values=$VPC Name=default,Values=true \
  --query "NetworkAcls[0].NetworkAclId" --output text)
aws ec2 replace-network-acl-association --association-id $ASSOC --network-acl-id $DEF_NACL
aws ec2 delete-network-acl --network-acl-id $NACL

aws ec2 terminate-instances --instance-ids $WEB $APP
aws ec2 wait instance-terminated --instance-ids $WEB $APP
aws ec2 delete-security-group --group-id $APP_SG
aws ec2 delete-security-group --group-id $WEB_SG
```

```
aclassoc-0e2ab07daef1d2b05
shutting-down	shutting-down
sg-04107ab1c2d9b809c	True
sg-01174d45145e519bd	True
```

#### 7. Làm bằng Terraform

Lab này là một stack riêng `infra/netlab-sg`, đọc VPC và subnet của stack `infra/network` bằng `data` source (tìm theo tag `Name`). Như vậy lab tạo và xoá thoải mái mà không đụng tới mạng chính.

<details markdown="1">
<summary><code>data.tf</code>: tìm VPC, subnet và AMI có sẵn</summary>

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnet" "public_a" {
  vpc_id = data.aws_vpc.main.id
  tags   = { Name = "todo-public-a" }
}

data "aws_subnet" "private" {
  for_each = toset(["todo-private-a", "todo-private-b"])
  vpc_id   = data.aws_vpc.main.id
  tags     = { Name = each.key }
}

# AMI Amazon Linux 2023 ARM mới nhất, AWS công bố qua SSM Parameter Store
data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}
```
</details>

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

variable "my_ip" {
  description = "IP public của laptop, dạng x.x.x.x/32"
  type        = string
}
```
</details>

##### 7.1. Security Group: mỗi rule một resource

```hcl
# ---------- Web tier: nhận HTTP từ laptop ----------
resource "aws_security_group" "web" {
  name        = "todo-web-sg"
  description = "Web tier: HTTP from my IP"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-web-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "web_http" {
  security_group_id = aws_security_group.web.id
  description       = "my laptop"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = var.my_ip
}

resource "aws_vpc_security_group_egress_rule" "web_all" {
  security_group_id = aws_security_group.web.id
  ip_protocol       = "-1" # mọi giao thức
  cidr_ipv4         = "0.0.0.0/0"
}

# ---------- App tier: chỉ nhận 8080 từ máy mang todo-web-sg ----------
resource "aws_security_group" "app" {
  name        = "todo-app-sg"
  description = "App tier: 8080 from web tier only"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-app-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "app_from_web" {
  security_group_id            = aws_security_group.app.id
  description                  = "from web tier"
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
  referenced_security_group_id = aws_security_group.web.id # nguồn là một SG, không phải CIDR
}
# Không khai báo egress cho app: Terraform xoá rule "allow all" mặc định.
# App vẫn trả lời được web vì Security Group là stateful.
```

| Thuộc tính | Nghĩa là gì | Ghi chú |
|---|---|---|
| `aws_security_group` | Chỉ tạo "cái hộp" SG | Đừng viết rule trong block `ingress {}`/`egress {}` của nó, dùng resource rule riêng như trên |
| `aws_vpc_security_group_ingress_rule` / `..._egress_rule` | Mỗi rule một resource, có ID `sgr-...` riêng | Sửa một rule không làm Terraform xoá tạo lại cả SG |
| `ip_protocol` | `tcp`, `udp`, `icmp`, `-1` | Với `-1` thì không ghi `from_port`/`to_port` |
| `cidr_ipv4` / `cidr_ipv6` | Nguồn hoặc đích là dải IP | Mỗi rule chỉ một nguồn |
| `referenced_security_group_id` | Nguồn hoặc đích là SG khác | Cách viết "app nhận từ web" |
| `prefix_list_id` | Nguồn hoặc đích là prefix list | |
| Rule egress mặc định | AWS tự thêm "cho hết" khi tạo SG; **Terraform xoá nó đi** | Muốn máy gọi ra được thì phải khai báo egress, như `web_all` |

Một SG không nên vừa có rule trong block `ingress {}` vừa có resource rule riêng: hai cách sẽ tranh nhau quản lý và mỗi lần `plan` lại thấy thay đổi.

##### 7.2. NACL

```hcl
# NACL cho subnet private: chỉ cho web tier (10.0.0.0/23) gọi cổng 8080
resource "aws_network_acl" "private" {
  vpc_id     = data.aws_vpc.main.id
  subnet_ids = [for s in data.aws_subnet.private : s.id]
  tags       = { Name = "todo-private-nacl" }
}

resource "aws_network_acl_rule" "in_8080_from_public" {
  network_acl_id = aws_network_acl.private.id
  egress         = false
  rule_number    = 100
  protocol       = "tcp"
  rule_action    = "allow"
  cidr_block     = "10.0.0.0/23" # todo-public-a và todo-public-b
  from_port      = 8080
  to_port        = 8080
}

resource "aws_network_acl_rule" "out_ephemeral_to_public" {
  network_acl_id = aws_network_acl.private.id
  egress         = true
  rule_number    = 100
  protocol       = "tcp"
  rule_action    = "allow"
  cidr_block     = "10.0.0.0/23"
  from_port      = 1024 # cổng tạm phía client
  to_port        = 65535
}
```

`subnet_ids` trong `aws_network_acl` tự lo việc thay association. Khi `destroy`, Terraform trả các subnet về NACL mặc định rồi mới xoá NACL.

`10.0.0.0/23` gộp hai subnet public `10.0.0.0/24` và `10.0.1.0/24` (Bài 8 có cách tính).

##### 7.3. Hai máy thử

<details markdown="1">
<summary><code>instances.tf</code> và <code>outputs.tf</code></summary>

```hcl
resource "aws_instance" "web" {
  ami                    = data.aws_ssm_parameter.al2023_arm.value
  instance_type          = "t4g.nano"
  subnet_id              = data.aws_subnet.public_a.id
  vpc_security_group_ids = [aws_security_group.web.id]
  iam_instance_profile   = "todo-netlab-ec2" # tạo ở Bài 9, cho SSM
  user_data              = file("${path.module}/web-userdata.sh")
  metadata_options { http_tokens = "required" }
  tags = { Name = "todo-web" }
}

resource "aws_instance" "app" {
  ami                    = data.aws_ssm_parameter.al2023_arm.value
  instance_type          = "t4g.nano"
  subnet_id              = data.aws_subnet.private["todo-private-a"].id
  vpc_security_group_ids = [aws_security_group.app.id]
  user_data              = file("${path.module}/app-userdata.sh")
  metadata_options { http_tokens = "required" }
  tags = { Name = "todo-app" }
}

output "web_instance_id" { value = aws_instance.web.id }
output "web_public_ip" { value = aws_instance.web.public_ip }
output "app_private_ip" { value = aws_instance.app.private_ip }
```
</details>

##### 7.4. Chạy và kiểm tra

```bash
cd infra/netlab-sg
terraform init
terraform plan -var my_ip=$(curl -s https://checkip.amazonaws.com)/32 -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Output của <code>plan</code> và <code>apply</code> (rút gọn)</summary>

```
Plan: 10 to add, 0 to change, 0 to destroy.

Changes to Outputs:
  + app_private_ip  = (known after apply)
  + web_instance_id = (known after apply)
  + web_public_ip   = (known after apply)
...
Apply complete! Resources: 10 added, 0 changed, 0 destroyed.

Outputs:

app_private_ip = "10.0.10.210"
web_instance_id = "i-03b644e277c47a5e8"
web_public_ip = "13.x.x.x"
```
</details>

Mười resource: 2 SG, 3 rule SG, 1 NACL, 2 rule NACL, 2 EC2.

```bash
curl -m 5 http://$(terraform output -raw web_public_ip)/
./run.sh $(terraform output -raw web_instance_id) 'curl -sS -m 5 http://10.0.10.210:8080/'
```

```
web on ip-10-0-0-125.ap-southeast-1.compute.internal
todo-api on ip-10-0-10-210.ap-southeast-1.compute.internal
```

Rule của `todo-app-sg` do Terraform tạo: chỉ một dòng inbound, **không có egress**, vẫn chạy.

```
-------------------------------------------------------------
|                DescribeSecurityGroupRules                 |
+--------+-------+--------+------------------------+--------+
| Egress | From  | Proto  |       SourceSG         |  To    |
+--------+-------+--------+------------------------+--------+
|  False |  8080 |  tcp   |  sg-0712a529b250b5ef3  |  8080  |
+--------+-------+--------+------------------------+--------+
```

Dọn:

```bash
terraform destroy -var my_ip=0.0.0.0/32
```

```
Destroy complete! Resources: 10 destroyed.
```

Giá trị `my_ip` lúc `destroy` không quan trọng, chỉ cần hợp lệ để Terraform chạy.

#### 8. Kiểm tra: firewall đã mở đúng chưa

Vẫn ba tầng như Bài 8 (mục 7). Với firewall, lỗi hay gặp nhất không phải là rule sai mà là **rule đúng nhưng gắn nhầm chỗ**: SG đúng nhưng máy dùng SG khác, NACL đúng nhưng subnet vẫn dùng NACL mặc định.

##### 8.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Rule của SG | `aws ec2 describe-security-group-rules --filters Name=group-id,Values=$APP_SG` (bảng ở mục 6.1) | Có dòng `Egress False`, `tcp 8080`, nguồn là SG của web |
| Máy đang dùng SG nào | `aws ec2 describe-instances --instance-ids $APP --query "Reservations[0].Instances[0].SecurityGroups[].GroupName"` | Có `todo-app-sg`. Một máy có thể có tới 5 SG, rule của chúng **cộng lại** |
| Máy nguồn có đúng là thành viên SG được tham chiếu | Cùng lệnh với `$WEB` | Có `todo-web-sg`. Rule "nguồn là SG" chỉ khớp với máy **thực sự gắn** SG đó |
| Subnet đang dùng NACL nào | `aws ec2 describe-network-acls --filters Name=association.subnet-id,Values=$PRI_A --query "NetworkAcls[0].[NetworkAclId,IsDefault]"` | NACL bạn vừa sửa. `True` nghĩa là subnet vẫn dùng NACL mặc định |
| Rule NACL đủ hai chiều | Lệnh `describe-network-acls` ở mục 6.4 | Chiều vào: cổng dịch vụ. Chiều ra: **1024-65535** về phía máy gọi |
| Thứ tự rule NACL | Cùng bảng | Không có rule `deny` số nhỏ hơn đứng trước rule `allow` bạn cần |

Sau khi dọn lab, cả VPC chỉ còn NACL mặc định, gắn cả bốn subnet:

```bash
aws ec2 describe-network-acls --filters Name=vpc-id,Values=$VPC --output table \
  --query "NetworkAcls[].{Id:NetworkAclId,Default:IsDefault,Subnets:length(Associations)}"
```

```
-------------------------------------------------
|              DescribeNetworkAcls              |
+---------+-------------------------+-----------+
| Default |           Id            |  Subnets  |
+---------+-------------------------+-----------+
|  True   |  acl-03932024ab18f4782  |  4        |
+---------+-------------------------+-----------+
```

##### 8.2. Hỏi AWS: Reachability Analyzer

Reachability Analyzer đọc route table, SG và NACL rồi trả lời "từ A tới B cổng X có đi được không". Nó **không gửi gói tin nào**, nên kiểm tra được cả khi máy đích chưa cài ứng dụng. Nếu không đi được, kết quả chỉ ra thành phần chặn (ID của SG, NACL hay route table).

Giá khoảng **0,10 USD mỗi lần phân tích**. Lab của bài này không chạy nó; dưới đây là lệnh để bạn tự thử:

```bash
NIP=$(aws ec2 create-network-insights-path --source $WEB --destination $APP \
  --protocol tcp --destination-port 8080 \
  --query NetworkInsightsPath.NetworkInsightsPathId --output text)
NIA=$(aws ec2 start-network-insights-analysis --network-insights-path-id $NIP \
  --query NetworkInsightsAnalysis.NetworkInsightsAnalysisId --output text)

# Đợi khoảng 1 phút, đến khi Status là succeeded
aws ec2 describe-network-insights-analyses --network-insights-analysis-ids $NIA \
  --query "NetworkInsightsAnalyses[0].[Status,NetworkPathFound]" --output text
```

| Tham số | Nghĩa là gì | Chọn gì |
|---|---|---|
| `--source`, `--destination` | ID của instance, ENI, IGW, endpoint, peering... | `$WEB`, `$APP` |
| `--protocol` | `tcp` hoặc `udp` | `tcp` |
| `--destination-port` | Cổng ở máy đích | `8080` |

`NetworkPathFound` là `True`: cấu hình cho phép đi. Là `False`: xem `NetworkInsightsAnalyses[0].Explanations` để biết rule nào chặn. Trên console: **VPC → Reachability Analyzer → Create and analyze path**.

Path lưu lại được và chạy lại nhiều lần (mỗi lần vẫn tính tiền). Xoá khi xong: `aws ec2 delete-network-insights-analysis --network-insights-analysis-id $NIA`, rồi `aws ec2 delete-network-insights-path --network-insights-path-id $NIP`.

##### 8.3. Thử thật

Trên **máy nguồn** (máy web), thử đúng cổng của ứng dụng. Không cần `curl` hay `nc`, bash tự mở được kết nối TCP:

```bash
timeout 3 bash -c '</dev/tcp/10.0.10.42/8080' && echo open
```

| Kết quả | Nghĩa là gì | Xem lại |
|---|---|---|
| In ra `open` | Kết nối TCP thành công | Firewall đúng. Nếu ứng dụng vẫn lỗi, lỗi nằm ở ứng dụng |
| Im lặng 3 giây, mã thoát `124` | **Timeout**: gói tin bị chặn hoặc không có đường | SG máy đích, NACL hai chiều, route (mục 4) |
| `Connection refused` ngay lập tức | **Refused**: tới được máy, nhưng không ai nghe cổng | Ứng dụng trên máy đích |

Trên **máy đích**, xem ứng dụng có thật sự nghe cổng đó không:

```bash
sudo ss -ltnp
```

Tìm dòng có `:8080`. Địa chỉ `0.0.0.0:8080` (hoặc `*:8080`) nghĩa là nghe mọi card mạng, máy khác gọi vào được. `127.0.0.1:8080` nghĩa là chỉ máy đó tự gọi được; máy web sẽ gặp **refused** dù firewall đã đúng.

`ping` không phải là phép thử tốt ở đây. SG không có rule ICMP nên `ping` sẽ timeout, kể cả khi cổng 8080 đã thông. Hãy thử thẳng cổng của ứng dụng.

#### Dọn tài nguyên

| Tài nguyên | Cách dọn | Tốn tiền nếu quên? |
|---|---|---|
| EC2 `todo-web`, `todo-app` (console, CLI) | Terminate | **Có**, ~0,1 USD/ngày mỗi máy cộng IPv4 public ~0,12 USD/ngày |
| `todo-web-sg`, `todo-app-sg` | Xoá app trước, web sau | Không |
| `todo-private-nacl` | Trả subnet về NACL mặc định, rồi xoá | Không, nhưng NACL bị quên sẽ chặn traffic ở các bài sau |
| Stack `infra/netlab-sg` | `terraform destroy` | |
| Role `todo-netlab-ec2` | **Giữ** cho Bài 11 | Không |
| Stack `infra/network` | **Giữ** | Không |

Kiểm tra lần cuối:

```bash
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running \
  --query "length(Reservations)"
aws ec2 describe-network-acls --filters Name=vpc-id,Values=$VPC \
  --query "NetworkAcls[].{Id:NetworkAclId,Default:IsDefault,Subnets:length(Associations)}" --output text
```

```
0
True	acl-03932024ab18f4782	4
```

Chỉ còn NACL mặc định, gắn với cả 4 subnet.

#### Tóm tắt

- **Security Group** gắn vào ENI, **stateful**, chỉ có allow, xét tất cả rule. Nguồn có thể là CIDR, **SG khác**, hoặc prefix list.
- SG mới: inbound chặn hết, outbound cho hết. Gói trả lời không cần rule outbound.
- Dùng **SG tham chiếu SG** cho các tầng nội bộ: `alb-sg → app-sg → db-sg`. Cách này không phụ thuộc IP, nên không phải sửa rule khi scale.
- **Network ACL** gắn vào subnet, **stateless**, có allow và deny, xét theo số thứ tự nhỏ đến lớn, rule đầu tiên khớp quyết định.
- NACL mặc định cho hết; NACL tự tạo chặn hết. Phải mở **cả hai chiều**, chiều trả lời là dải **cổng tạm 1024–65535**.
- Chặn một IP cụ thể: chỉ NACL làm được (rule deny số nhỏ hơn rule allow).
- **Timeout** = gói bị bỏ (SG, NACL, route). **Refused** = tới được máy nhưng không ai nghe cổng.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Chặn một dải IP cụ thể đang tấn công" | **NACL** rule deny (SG không có deny) |
| "Tầng DB chỉ nhận kết nối từ tầng app" | SG của DB, inbound với nguồn là **SG của app** |
| "Cho phép inbound HTTP nhưng client không nhận được phản hồi" | NACL thiếu outbound **1024–65535** (stateless) |
| "Stateful" | Security Group |
| "Stateless", "rule number", "evaluated in order" | Network ACL |
| "Rule deny không có tác dụng" | Rule allow số nhỏ hơn đã khớp trước |
| "SG mới tạo, chưa thêm rule" | Không ai vào được; máy vẫn ra được |
| "Thay đổi SG có hiệu lực khi nào" | Ngay lập tức, không cần restart |
| "Một subnet gắn được bao nhiêu NACL" | Đúng một. Một NACL gắn được nhiều subnet |
| "Một instance có nhiều SG" | Được (5 SG mỗi ENI mặc định), rule cộng dồn |
| "Kiểm soát ở cấp subnet" / "lớp phòng thủ thứ hai" | NACL |
| "Chỉ cho CloudFront gọi vào ALB" | SG của ALB, nguồn là prefix list `com.amazonaws.global.cloudfront.origin-facing` |

#### Câu hỏi ôn tập

**Câu 1.** Một kiến trúc ba tầng có ALB, EC2 trong Auto Scaling group, và RDS. Cách cấu hình nào để RDS chỉ nhận kết nối từ các EC2, kể cả khi Auto Scaling thêm máy mới?

- A. Security Group của RDS cho phép cổng 5432 từ IP private của từng EC2.
- B. Security Group của RDS cho phép cổng 5432 từ Security Group của EC2.
- C. NACL của subnet DB cho phép 5432 từ `0.0.0.0/0`.
- D. Security Group của RDS cho phép 5432 từ `0.0.0.0/0` và đặt RDS trong subnet private.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Máy mới mang SG của EC2 sẽ tự được phép. A phải sửa rule mỗi khi scale. C quá rộng và không phân biệt được máy. D dựa hoàn toàn vào subnet, mọi thứ trong VPC đều vào được DB.
</details>

**Câu 2.** Một web server trong subnet public có Security Group cho phép inbound TCP 443 từ `0.0.0.0/0`. Subnet dùng một NACL tự tạo với inbound rule 100 allow TCP 443 từ `0.0.0.0/0`, outbound chỉ có rule mặc định `*` deny. Người dùng báo không vào được web. Vì sao?

- A. Security Group thiếu rule outbound 443.
- B. NACL thiếu rule outbound cho cổng tạm 1024–65535 tới `0.0.0.0/0`.
- C. NACL thiếu rule inbound cho cổng tạm.
- D. Web server cần Elastic IP.

<details markdown="1">
<summary>Đáp án</summary>

**B.** NACL stateless: gói trả lời từ cổng 443 về cổng tạm của người dùng bị dòng `*` ở outbound chặn. A sai vì SG stateful, trả lời tự đi ra. C không liên quan: cổng tạm nằm ở phía người dùng, chỉ xuất hiện trong gói trả lời đi ra.
</details>

**Câu 3.** Log cho thấy một dải IP `198.51.100.0/24` đang dò cổng ứng dụng. Cách chặn nhanh nhất ở mức mạng trong VPC?

- A. Thêm rule deny vào Security Group.
- B. Thêm inbound rule deny `198.51.100.0/24` vào NACL của subnet, với số rule nhỏ hơn rule allow hiện có.
- C. Thêm inbound rule deny vào NACL với số rule 32767.
- D. Xoá Internet Gateway.

<details markdown="1">
<summary>Đáp án</summary>

**B.** NACL có deny và xét theo thứ tự, nên rule deny phải đứng trước rule allow. A sai vì SG không có deny. C không làm được: 32767 là rule `*` cố định, và số lớn hơn rule allow thì không bao giờ được xét tới. D cắt toàn bộ ứng dụng.
</details>

**Câu 4.** Kỹ sư thêm rule vào Security Group và NACL để mở cổng 9000 cho một ứng dụng mới. `curl` từ máy khác trả về ngay lập tức `Connection refused`. Bước kiểm tra tiếp theo hợp lý nhất?

- A. Thêm rule outbound 9000 vào Security Group.
- B. Kiểm tra NACL outbound.
- C. Kiểm tra ứng dụng trên máy đích có đang chạy và nghe đúng cổng 9000 trên đúng địa chỉ không.
- D. Kiểm tra route table.

<details markdown="1">
<summary>Đáp án</summary>

**C.** "Refused" trả về ngay nghĩa là gói tin đã tới máy và hệ điều hành trả lời không có ai nghe cổng đó. Nếu SG, NACL hoặc route chặn, lỗi sẽ là timeout. Thường gặp: ứng dụng chỉ nghe `127.0.0.1` thay vì `0.0.0.0`.
</details>

**Câu 5.** Phát biểu nào **đúng** về Security Group?

- A. Rule được xét theo số thứ tự, rule đầu tiên khớp quyết định.
- B. Một Security Group gắn vào subnet và áp dụng cho mọi máy trong subnet.
- C. Security Group mới tạo cho phép mọi traffic đi ra và chặn mọi traffic đi vào.

- D. Muốn trả lời request đã cho vào, phải có rule outbound tương ứng.

<details markdown="1">
<summary>Đáp án</summary>

**C.** A và B là đặc điểm của NACL. D sai vì SG stateful.
</details>

Hai lớp firewall đã xong cho một VPC. Bài tiếp theo nối **nhiều VPC** và nối VPC với **văn phòng**: VPC Peering, Transit Gateway, VPN, Direct Connect, PrivateLink. Bài đó cũng bật **VPC Flow Logs** để nhìn thấy từng gói tin bị `ACCEPT` hay `REJECT`, thay vì đoán từ lỗi timeout.
