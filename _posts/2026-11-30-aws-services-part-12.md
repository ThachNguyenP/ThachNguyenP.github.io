---
layout: post
title:  "235. AWS cho backend developer (Bài 12: EC2 phần 1: tạo một máy, giải thích từng tham số)."
date:   2026-11-30 09:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2, AMI, Instance Type, User Data, IMDSv2, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 12
---
Bốn bài VPC vừa rồi dựng xong "mặt bằng": mạng, subnet, đường ra Internet, firewall. Giờ là lúc đặt máy lên đó.

Với VPS, bạn vào trang nhà cung cấp, chọn "Ubuntu, 2 CPU, 2 GB RAM", bấm tạo, nhận IP và mật khẩu root. Xong. **EC2** (Elastic Compute Cloud) cũng là thuê máy ảo, nhưng màn hình tạo máy có tới hơn 40 ô. Người mới thường bấm Next liên tục, rồi vài tuần sau mới phát hiện máy nằm sai VPC, IP public đổi sau mỗi lần tắt máy, hoặc ổ đĩa không mã hoá.

Bài này đi qua **từng ô** trên màn hình đó, theo đúng thứ tự console hiển thị. Máy tạo ra chạy nginx, tự in ra ID và AZ của mình. Bạn sẽ SSH vào, đọc metadata, tắt bật máy, đổi cấu hình, rồi làm lại tất cả bằng CLI và Terraform.

> **Trong bài này**
> - Bạn sẽ làm được: đọc tên một instance type và chọn cho đúng; tìm AMI mới nhất mà không cần chép tay ID; tạo máy EC2 bằng console, CLI và Terraform với ổ đĩa mã hoá, chỉ cho phép IMDSv2, user data cài nginx; SSH vào máy, đọc metadata; hiểu cái gì tính tiền và cái gì thay đổi khi stop, start và terminate máy.
> - Lab: 60 phút. Chi phí: khoảng **0,05 USD** (vài máy `t4g.micro` trong khoảng một giờ, 0,0106 USD/giờ mỗi máy, cộng 0,005 USD/giờ cho mỗi IPv4 public).
> - Đề thi SAA-C03: D2 (bền vững), D3 (hiệu năng), D4 (chi phí). Đề hay hỏi chọn họ máy theo tải, user data, IMDSv2, stop máy và terminate máy khác nhau thế nào, và vì sao IP public đổi sau khi dừng rồi bật lại.

> **Thuật ngữ trong bài**
> - **Instance**: một máy ảo EC2. Mỗi máy có ID dạng `i-07c02edaaecb526d1`.
> - **Instance type**: "gói cấu hình" của máy, ví dụ `t4g.micro` = 2 vCPU, 1 GiB RAM.
> - **AMI** (Amazon Machine Image): khuôn đúc của máy, gồm hệ điều hành và snapshot của ổ gốc. Giống file ISO, nhưng đã cài sẵn.
> - **Key pair**: cặp khoá SSH. AWS giữ public key, bạn giữ private key.
> - **EBS volume**: ổ đĩa mạng gắn vào máy. Ổ gốc chứa hệ điều hành là một EBS volume.
> - **User data**: script bạn đưa vào lúc tạo máy, chạy một lần ở lần khởi động đầu tiên.
> - **Instance metadata (IMDS)**: một địa chỉ HTTP đặc biệt `169.254.169.254` chỉ gọi được từ trong máy, trả lời câu hỏi "tôi là máy nào, IP gì, ở AZ nào".
> - **vCPU**: một luồng CPU ảo. Với máy Graviton (ARM), mỗi vCPU là một nhân vật lý.

#### 1. Một máy EC2 gồm những mảnh nào

Trên VPS, "máy" là một khối: CPU, RAM, ổ đĩa, IP đi cùng nhau, hỏng thì hỏng cả. Trên EC2, máy được **lắp từ nhiều mảnh rời**, mỗi mảnh có vòng đời riêng:

![Sơ đồ các mảnh của một EC2: bên trái là những thứ chọn lúc tạo máy gồm AMI (hệ điều hành và snapshot ổ gốc), key pair (public key vào authorized_keys), user data (script chạy một lần lúc boot đầu), IAM instance profile (role, gắn ở Bài 13). Ở giữa là instance t4g.micro 2 vCPU 1 GiB trong subnet todo-public-a của todo-vpc, bên trong có Amazon Linux 2023 và địa chỉ metadata 169.254.169.254. Bên phải instance là card mạng ENI eth0 với IP private 10.0.0.8, IP public đổi khi stop, Security Group mở 22 và 80 cho laptop. Bên dưới là EBS volume gốc gp3 8 GiB mã hoá, tạo từ snapshot trong AMI. Laptop đi qua Internet Gateway tới ENI. Ghi chú tính tiền: running tính giờ máy cộng IPv4 public, stopped chỉ còn EBS, terminated hết]({{ site.baseurl }}/assets/images/post_235/ec2-anatomy.svg)

| Mảnh | Trên VPS tương đương | Tồn tại bao lâu |
|---|---|---|
| **Instance** (CPU + RAM) | Chính con VPS | Tới khi terminate máy |
| **AMI** | File ISO, hoặc bản cài sẵn của nhà cung cấp | Độc lập với máy. Một AMI tạo được hàng nghìn máy |
| **EBS volume** | Ổ cứng | Có thể tồn tại lâu hơn máy, tháo ra gắn sang máy khác (Bài 14) |

| **ENI** (card mạng) + **Security Group** | Card mạng + `ufw` | ENI chính đi theo máy. SG dùng chung cho nhiều máy |
| **IP public** | IP của VPS | **Mất khi stop máy**, nhận IP mới khi start lại. Muốn cố định dùng Elastic IP (Bài 15) |
| **Key pair** | `~/.ssh/authorized_keys` | Chỉ dùng lúc tạo máy, AWS chép public key vào máy |
| **User data** | Script cài đặt bạn tự chạy sau khi nhận máy | Chạy một lần ở lần boot đầu |

Hiểu sơ đồ này sẽ giải thích được hầu hết "chuyện lạ" của EC2. Ví dụ: đổi instance type mà dữ liệu còn nguyên, vì dữ liệu nằm trên EBS chứ không nằm trong instance.

#### 2. Chọn instance type

##### 2.1. Đọc tên một instance type

Tên `m7g.large` có bốn phần:

| Phần | Ví dụ | Nghĩa là gì |
|---|---|---|
| Họ (family) | `m` | Máy dùng cho việc gì (bảng dưới) |
| Thế hệ | `7` | Số càng lớn càng mới. Máy mới thường **rẻ hơn và nhanh hơn** máy cũ cùng cỡ |
| Thuộc tính | `g` | `g` = CPU Graviton của AWS (ARM). `i` = Intel, `a` = AMD. `d` = có ổ NVMe gắn liền (instance store, Bài 14). `n` = mạng nhanh. `e` = thêm RAM hoặc ổ |
| Cỡ | `large` | `nano`, `micro`, `small`, `medium`, `large`, `xlarge`, `2xlarge`... Từ `large` trở lên, lên một cỡ thì CPU và RAM gấp đôi, giá gấp đôi |

Các họ hay gặp:

| Họ | Dùng cho | Ví dụ | Với todo API |
|---|---|---|---|
| `t` (burstable) | Tải nhẹ, thỉnh thoảng mới cao: web nhỏ, môi trường dev | `t4g.micro`, `t3.small` | **Dùng ở lab này** |
| `m` (general purpose) | Cân bằng CPU và RAM: phần lớn backend | `m7g.large` | Production vừa phải |
| `c` (compute optimized) | Nhiều CPU: encode video, batch, game server | `c7g.large` | API tính toán nặng |
| `r`, `x` (memory optimized) | Nhiều RAM: cache, database tự quản, phân tích trong RAM | `r7g.large` | Redis tự cài |
| `i`, `d` (storage optimized) | Ổ NVMe cực nhanh gắn liền máy | `i4i.large` | Database tự quản lớn |
| `p`, `g`, `inf`, `trn` (accelerated) | GPU, chip AI | `g5.xlarge` | Chạy model AI |

So sánh vài loại bằng CLI (output thật):

```bash
aws ec2 describe-instance-types --instance-types t4g.nano t4g.micro t3.micro m7g.large c7g.large r7g.large m7i.large --output table \
  --query "sort_by(InstanceTypes,&InstanceType)[].{Type:InstanceType,Arch:ProcessorInfo.SupportedArchitectures[0],vCPU:VCpuInfo.DefaultVCpus,MemMiB:MemoryInfo.SizeInMiB,Net:NetworkInfo.NetworkPerformance,Burst:BurstablePerformanceSupported}"
```

```
--------------------------------------------------------------------------
|                          DescribeInstanceTypes                         |
+--------+--------+---------+----------------------+------------+--------+
|  Arch  | Burst  | MemMiB  |         Net          |   Type     | vCPU   |
+--------+--------+---------+----------------------+------------+--------+
|  arm64 |  False |  4096   |  Up to 12.5 Gigabit  |  c7g.large |  2     |
|  arm64 |  False |  8192   |  Up to 12.5 Gigabit  |  m7g.large |  2     |
|  x86_64|  False |  8192   |  Up to 12.5 Gigabit  |  m7i.large |  2     |
|  arm64 |  False |  16384  |  Up to 12.5 Gigabit  |  r7g.large |  2     |
|  x86_64|  True  |  1024   |  Up to 5 Gigabit     |  t3.micro  |  2     |
|  arm64 |  True  |  1024   |  Up to 5 Gigabit     |  t4g.micro |  2     |
|  arm64 |  True  |  512    |  Up to 5 Gigabit     |  t4g.nano  |  2     |
+--------+--------+---------+----------------------+------------+--------+
```

Cùng 2 vCPU, `c7g.large` có 4 GiB RAM, `m7g.large` có 8 GiB, `r7g.large` có 16 GiB. Tỉ lệ RAM trên CPU là thứ phân biệt `c`, `m`, `r`.

##### 2.2. Giá

Giá On-Demand ở Singapore, Linux, lấy từ Pricing API của AWS (`aws pricing get-products`):

| Instance type | USD/giờ | USD/tháng (730 giờ) |
|---|---|---|
| `t4g.nano` | 0,0053 | ~3,9 |
| `t4g.micro` | 0,0106 | ~7,7 |
| `t3.micro` | 0,0132 | ~9,6 |
| `c7g.large` | 0,0833 | ~60,8 |
| `m7g.large` | 0,102 | ~74,5 |

Cộng thêm hai khoản luôn đi kèm:

- **IPv4 public**: 0,005 USD/giờ mỗi địa chỉ (~3,65 USD/tháng). Với `t4g.nano`, tiền IP gần bằng tiền máy.
- **Ổ EBS gp3**: 0,096 USD mỗi GB mỗi tháng. Ổ gốc 8 GB là ~0,77 USD/tháng, **vẫn tính khi máy đã stop**.

EC2 Linux tính tiền **theo giây**, tối thiểu 60 giây mỗi lần máy chạy. Chạy lab một giờ rồi terminate máy, bạn chỉ trả tiền một giờ.

Hai điều nên nhớ khi chọn:

- **Graviton (`g`) rẻ hơn x86 cùng cỡ** (ở bảng trên, `t4g.micro` rẻ hơn `t3.micro` khoảng 20%). Python, Node.js, Java, Go đều chạy tốt trên ARM. Chỉ cần cẩn thận nếu dùng thư viện native chỉ có bản x86, hoặc Docker image chỉ build cho `amd64`.
- **Bắt đầu nhỏ, đo rồi mới tăng.** Muốn đổi instance type chỉ cần stop máy, đổi, rồi start lại (mục 5.5). Không cần chọn "dư cho chắc".

##### 2.3. Họ `t` và CPU credit

Máy họ `t` không được dùng 100% CPU liên tục. Mỗi cỡ có một **mức nền (baseline)**, ví dụ `t4g.micro` là 10% mỗi vCPU. Khi máy chạy dưới mức nền, nó **tích CPU credit**. Khi cần chạy cao hơn (một đợt request đột biến), nó **tiêu credit** để "bùng" (burst) lên tới 100%.

Hết credit thì sao? Tuỳ chế độ **Credit specification**:

| Chế độ | Hết credit | Tiền | Khi nào dùng |
|---|---|---|---|
| `standard` | CPU bị **kìm** về mức nền. App chậm hẳn đi | Không phát sinh | Lab, dev, khi bạn muốn biết chắc hoá đơn |
| `unlimited` (mặc định của `t3`, `t4g`) | Vẫn chạy nhanh | Trả thêm 0,04 USD cho mỗi vCPU-giờ vượt mức nền (giá `t4g` ở Singapore) | Production dùng họ `t`, khi chậm còn tệ hơn tốn thêm ít tiền |

Nếu một máy `t` **luôn** chạy trên mức nền, đó là dấu hiệu nên chuyển sang `m` hoặc `c`: trả tiền "unlimited" liên tục thường đắt hơn máy không burst.

#### 3. Vòng đời của một máy và tiền

```
           launch
             │
             ▼
         ┌────────┐  reboot (vẫn running)
         │pending │
         └───┬────┘
             ▼
   ┌────► running ─────────────┐
   │         │ stop             │ terminate
   │         ▼                  ▼
   │     stopping          shutting-down
   │         ▼                  ▼
   └──── stopped ─────────► terminated
  start            terminate   (biến mất sau khoảng 1 giờ)
```

| Hành động | Giống trên VPS | Dữ liệu ổ EBS | RAM | IP private | IP public | Tiền máy | Tiền EBS |
|---|---|---|---|---|---|---|---|
| **Reboot** | `sudo reboot` | Còn | Mất | Giữ | **Giữ** | Vẫn tính | Tính |
| **Stop** | Tắt máy | Còn | Mất | Giữ | **Mất**, start lại nhận IP mới | Ngừng tính | **Vẫn tính** |
| **Hibernate** | Ngủ đông | Còn, kèm nội dung RAM ghi xuống ổ | Được khôi phục | Giữ | Mất | Ngừng tính | Tính |
| **Terminate** | Huỷ VPS | Ổ gốc bị xoá (nếu *Delete on termination* = Yes) | Mất | Mất | Mất | Ngừng | Ngừng (ổ đã xoá) |

Khi stop rồi start lại, máy có thể được chuyển sang **một máy chủ vật lý khác** trong cùng AZ. Đó là cách đơn giản nhất để xử lý một máy đang chạy trên phần cứng hỏng: khi AWS gửi thông báo "scheduled retirement", bạn chỉ cần stop máy rồi start lại.

Hibernate phải bật **lúc tạo máy**, ổ gốc phải mã hoá và đủ chỗ chứa RAM. Lab này không dùng, nhưng đề thi hay hỏi "khởi động lại nhanh, giữ nguyên trạng thái trong RAM".

#### 4. Lab bằng console: tạo máy, từng ô một

Mở **EC2 → Instances → Launch instances**. Màn hình là một trang dài, chia thành các khung. Ta đi từ trên xuống.

##### 4.1. Name and tags, và AMI

Ô **Name** chỉ là tag `Name`. Gõ `todo-ec2-console`. Nút **Add additional tags** cho thêm tag khác (ví dụ `Project=aws-lab`) và chọn gắn tag cho cả máy, ổ đĩa, card mạng.

![Khung Application and OS Images: tab Quick Start với các lựa chọn Amazon Linux, macOS, Ubuntu, Windows, Red Hat, SUSE Linux, Debian, ô Browse more AMIs; ô Amazon Machine Image chọn Amazon Linux 2023 kernel-6.18 AMI với hai ID x86 và Arm; Architecture 64-bit (Arm), Boot mode uefi, AMI ID ami-0ab7d9cfc30047a18, Creation Date 2026-12-03, Username ec2-user, Verified provider]({{ site.baseurl }}/assets/images/post_235/console-01-ami.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Quick Start** | AMI phổ biến do AWS hoặc hãng phần mềm làm sẵn | Amazon Linux | Đội quen Ubuntu thì chọn Ubuntu, hướng dẫn trong series vẫn đúng gần hết |
| **Browse more AMIs** | Ba nguồn: AMI của bạn (*My AMIs*, Bài 14), **AWS Marketplace** (có phí bản quyền), **Community AMIs** (ai cũng đăng được) | Không dùng | Community AMI: chỉ dùng khi tin người đăng, vì AMI có thể chứa sẵn mã độc |
| **Amazon Machine Image** | Bản AMI cụ thể. Mỗi bản có hai ID: x86 và Arm | Amazon Linux 2023 | |
| **Architecture** | Kiến trúc CPU. Phải khớp với instance type | **64-bit (Arm)** để dùng Graviton | x86 khi phần mềm chỉ có bản x86 |
| **AMI ID** | ID **khác nhau ở mỗi region** và đổi mỗi khi AWS ra bản mới | Tự điền | Đừng chép cứng vào code. Dùng tham số SSM (mục 5.1) |
| **Username** | User mặc định để SSH | `ec2-user` | Ubuntu là `ubuntu`, Debian là `admin` |

**Amazon Linux 2023** (AL2023) là bản Linux của AWS: họ Fedora, quản lý gói bằng `dnf`, có sẵn AWS CLI và SSM Agent, cập nhật bảo mật tới 2029. Đây là lựa chọn mặc định của cả series.

##### 4.2. Instance type

![Khung Instance type: t4g.micro, Family t4g, AWS Graviton, 2 vCPU, 1 GiB Memory, Current generation true, Free tier eligible; giá On-Demand Linux 0.0106 USD per Hour, Ubuntu Pro 0.0141, SUSE 0.0106, RHEL 0.0394; công tắc All generations, liên kết Compare instance types]({{ site.baseurl }}/assets/images/post_235/console-02-instance-type.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Instance type** | Gói CPU, RAM, mạng. Console hiện sẵn giá theo giờ cho từng hệ điều hành | `t4g.micro` | Theo mục 2 |
| **All generations** | Hiện cả các thế hệ cũ (`t2`, `m4`...) | Tắt | Hầu như không cần: thế hệ cũ đắt hơn |
| **Compare instance types** | Bảng lọc theo vCPU, RAM, giá | | Khi phân vân giữa vài loại |
| **Free tier eligible** | Loại máy được tính vào Free Tier của tài khoản (Bài 2) | | |

Giá RHEL cao hơn hẳn Linux vì gồm phí bản quyền Red Hat. Cùng một máy, hệ điều hành quyết định một phần giá.

##### 4.3. Key pair

Nút **Create new key pair** mở hộp thoại:

![Hộp thoại Create key pair: ô Key pair name; Key pair type RSA hoặc ED25519; Private key file format .pem (OpenSSH) hoặc .ppk (PuTTY); cảnh báo lưu private key ở nơi an toàn vì sẽ cần khi kết nối]({{ site.baseurl }}/assets/images/post_235/console-03-create-key-pair.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Key pair name** | Tên trong region này | `todo-key` (đã tạo bằng CLI ở mục 5.2, ở đây chỉ chọn lại) | |
| **Key pair type** | Thuật toán. ED25519 ngắn, nhanh, an toàn | **ED25519** | RSA khi phải SSH từ phần mềm cũ, hoặc máy Windows (Windows **chỉ** nhận RSA) |
| **Private key file format** | `.pem` cho `ssh` trên macOS/Linux, `.ppk` cho PuTTY | `.pem` | |

Bấm **Create key pair**, trình duyệt tải về file private key **một lần duy nhất**. AWS không lưu bản nào. Mất file là mất đường SSH bằng key đó.

Ô **Key pair name** ở form chính có thêm lựa chọn *Proceed without a key pair*. Không có key thì không SSH được, nhưng vẫn vào máy được bằng **Session Manager** (Bài 13). Production nên đi hướng này: không key, không mở cổng 22.

##### 4.4. Network settings

Mặc định console chọn **VPC mặc định** (`172.31.0.0/16`) và tạo Security Group mới tên `launch-wizard-1` mở SSH cho cả Internet. Đây là hai lý do phổ biến nhất khiến máy "nằm sai chỗ". Bấm **Edit**:

![Khung Network settings sau khi bấm Edit: VPC vpc-03bee699b4f3f2d20 (todo-vpc) 10.0.0.0/16; Subnet subnet-09f1a44ab8d51536c todo-public-a, ap-southeast-1a, 250 IP còn trống, CIDR 10.0.0.0/24; Auto-assign public IP Enable; Firewall: Create security group hoặc Select existing security group]({{ site.baseurl }}/assets/images/post_235/console-04-network.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **VPC** | Mạng chứa máy (Bài 8) | `todo-vpc` | |
| **Subnet** | Subnet quyết định **AZ** của máy và việc máy có đường ra Internet hay không | `todo-public-a` | Máy app, database: subnet private |
| **Auto-assign public IP** | Cấp IPv4 public cho máy. Mặc định theo cài đặt của subnet | Enable | **Disable** cho máy ở subnet private. Nhớ mỗi IP public tốn 0,005 USD/giờ |
| **Firewall (security groups)** | Tạo SG mới hoặc chọn SG có sẵn (Bài 10) | **Select existing**: `todo-ec2-sg` (mở 22 và 80 cho IP laptop) | Không bao giờ để SSH mở `0.0.0.0/0` |
| **Advanced network configuration** | Thêm card mạng, đặt IP private cố định, gắn IPv6 | Mặc định | Khi cần IP private biết trước |

##### 4.5. Configure storage

Bấm **Advanced** ở góc khung để thấy đủ các ô của ổ gốc:

![Khung Storage (volumes) dạng Advanced: Volume 1 (AMI Root) Storage type EBS, Device name /dev/xvda, Snapshot snap-01e7fafbf55466395, Size 8 GiB, Volume type gp3, IOPS 3000, Delete on termination Yes, Encrypted đã chọn Encrypted, KMS key, Throughput 125, Volume initialization rate, Multi Availability Zone configuration (new), Standby Availability Zone]({{ site.baseurl }}/assets/images/post_235/console-05-storage.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Size (GiB)** | Dung lượng ổ gốc. Không được nhỏ hơn snapshot của AMI | 8 | Tăng sau được mà không tắt máy (Bài 14) |
| **Volume type** | Loại ổ. `gp3` là SSD đa dụng, rẻ hơn `gp2` | `gp3` | Bài 14 so sánh đủ các loại |
| **IOPS**, **Throughput** | Tốc độ ổ. `gp3` có sẵn 3000 IOPS và 125 MiB/s, mua thêm nếu cần | Mặc định | Database ghi nhiều |
| **Delete on termination** | Terminate máy thì xoá luôn ổ này | Yes | **No** khi ổ chứa dữ liệu cần giữ lại sau khi terminate máy |
| **Encrypted** | Mã hoá ổ bằng KMS. Gần như không ảnh hưởng tốc độ | **Encrypted** | Luôn bật. Tốt hơn nữa: bật *EBS encryption by default* cho cả region (Bài 14) |
| **KMS key** | Key dùng để mã hoá. Bỏ trống là dùng key AWS quản lý `aws/ebs` | Bỏ trống | Key riêng khi cần kiểm soát ai giải mã được (Bài 35) |
| **Snapshot** | Ổ gốc được tạo từ snapshot nằm trong AMI | Tự điền | |
| **Multi Availability Zone configuration** | Tuỳ chọn mới: giữ thêm một bản của ổ ở AZ dự phòng. Pricing API ghi giá gp3 dạng này là 0,192 USD/GB-tháng, gấp đôi gp3 thường | Bỏ trống | Bài này không dùng |

Phần **File systems** bên dưới dùng để gắn sẵn ổ mạng dùng chung (EFS, FSx) lúc tạo máy. Bài 14 làm việc này.

##### 4.6. Advanced details

Khung cuối cùng, mặc định đóng. Nhiều ô ở đây ảnh hưởng tới bảo mật, nên đáng đọc hết một lần.

![Advanced details phần đầu: Domain join directory, IAM instance profile với nút Create new IAM profile, Hostname type IP name, DNS Hostname với Enable IP name IPv4 DNS requests, Enable resource-based IPv4 DNS requests, Instance auto-recovery]({{ site.baseurl }}/assets/images/post_235/console-06-advanced-1.jpg)

![Advanced details phần giữa: Instance auto-recovery, Shutdown behavior Stop, Stop - Hibernate behavior, Termination protection, Stop protection, Detailed CloudWatch monitoring]({{ site.baseurl }}/assets/images/post_235/console-07-advanced-2.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Domain join directory** | Cho máy Windows vào Active Directory | Bỏ trống | |
| **IAM instance profile** | Role cho code trong máy gọi API của AWS mà không cần access key (Bài 6) | **Bỏ trống** (để thấy metadata trả `404` ở mục 5.4) | Bài 13 gắn `todo-api-ec2` để dùng Session Manager |
| **Hostname type** | Tên máy dạng `ip-10-0-0-72` (*IP name*) hay `i-0c79...` (*Resource name*) | IP name | Resource name dễ đọc trong log hơn |
| **Instance auto-recovery** | Phần cứng hỏng thì AWS tự chuyển máy sang host khác, giữ ID, IP, ổ EBS | Mặc định (bật) | |
| **Shutdown behavior** | Khi bạn chạy `sudo shutdown` **trong máy** thì máy dừng (stop) hay bị xoá (terminate) | Stop | Terminate cho máy chạy một lần rồi tự huỷ (batch job) |
| **Stop - Hibernate behavior** | Cho phép hibernate (mục 3) | Bỏ trống | |
| **Termination protection** | Chặn việc terminate máy bằng console hay API cho tới khi tắt cờ này | Bỏ trống (bật thử bằng CLI ở mục 5.5) | Máy production quan trọng |
| **Stop protection** | Giống trên, nhưng chặn việc stop máy | Bỏ trống | |
| **Detailed CloudWatch monitoring** | Metric mỗi 1 phút thay vì 5 phút, có tính phí | Tắt | Khi cần Auto Scaling phản ứng nhanh (Bài 19) |

![Advanced details phần sau: Metric categories, Credit specification đổi thành Standard, Placement group, EBS-optimized instance Enable, Instance bandwidth configuration, Purchasing option: None, Interruptible Capacity Reservations]({{ site.baseurl }}/assets/images/post_235/console-08-advanced-3.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Credit specification** | Chế độ của họ `t` (mục 2.3). Console để mặc định **Unlimited** | **Standard** | Unlimited cho production dùng họ `t` |
| **Placement group** | Xếp các máy gần nhau hoặc tách xa nhau | Bỏ trống | Bài 15 |
| **EBS-optimized instance** | Đường mạng riêng cho ổ EBS. Các thế hệ mới luôn bật, không mất thêm tiền | Enable | |
| **Purchasing option** | On-Demand (mặc định), Spot, Capacity Reservation | None (On-Demand) | Bài 15 |
| **Tenancy** (phía dưới) | Chạy chung phần cứng với khách khác (*Shared*) hay phần cứng riêng (*Dedicated*) | Shared | Yêu cầu tuân thủ hoặc bản quyền theo socket (Bài 15) |

Các ô **RAM disk ID**, **Kernel ID**, **Nitro Enclave**, **License configurations**, **CPU options** để mặc định. Chúng phục vụ những trường hợp rất riêng: AMI cũ, xử lý dữ liệu mật trong vùng tách biệt, quản lý bản quyền phần mềm.

**Metadata** là phần quan trọng nhất trong khung này:

![Metadata options: Metadata accessible Enabled, Metadata IPv6 endpoint, Metadata version V2 only (token required) kèm cảnh báo ứng dụng dùng V1 sẽ lỗi, Metadata response hop limit 2, Allow tags in metadata]({{ site.baseurl }}/assets/images/post_235/console-09-metadata.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Metadata accessible** | Bật/tắt địa chỉ `169.254.169.254` trong máy | Enabled | Tắt khi máy không cần role, không cần metadata (hiếm) |
| **Metadata version** | V1 trả lời mọi request GET. **V2** bắt buộc xin token trước bằng một request `PUT` | **V2 only** | Không đổi. AMI AL2023 tự đặt V2 only |
| **Metadata response hop limit** | Gói trả lời đi qua tối đa bao nhiêu "bước mạng". `1` = chỉ chính máy; `2` = cả container chạy trong máy | Để 2 (AMI AL2023 đặt sẵn) | `1` nếu máy không chạy Docker. Bản CLI ở mục 5.3 đặt `1` |
| **Allow tags in metadata** | Đọc tag của máy qua metadata | Bỏ trống | Khi app cần biết tag `Environment` của chính nó |

Vì sao V2 quan trọng? Metadata chứa **credential tạm thời của role** gắn vào máy. Với V1, nếu app của bạn có lỗi **SSRF** (kẻ tấn công lừa server gửi request tới một URL họ chọn), họ chỉ cần bảo server GET `http://169.254.169.254/latest/meta-data/iam/security-credentials/...` là lấy được key. V2 đòi một request `PUT` có header riêng trước, mà lỗi SSRF thông thường không gửi được. Năm 2019 Capital One mất dữ liệu hơn 100 triệu khách hàng theo đúng kịch bản này.

Cuối cùng là **User data**:

![Ô User data với nút Choose file và ô nhập script bash: cài nginx bằng dnf, lấy token IMDSv2, đọc instance-id, instance-type, availability-zone, ghi vào trang index của nginx, rồi systemctl enable --now nginx]({{ site.baseurl }}/assets/images/post_235/console-10-user-data.jpg)

```bash
#!/bin/bash
# Chạy một lần, bằng root, ở lần khởi động đầu tiên
dnf install -y nginx
TOKEN=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
md() { curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/$1; }
echo "Hello from $(md instance-id) ($(md instance-type)) in $(md placement/availability-zone)" > /usr/share/nginx/html/index.html
systemctl enable --now nginx
```

| Điều cần biết về user data | Chi tiết |
|---|---|
| Ai chạy | **cloud-init** trong máy, bằng **root** |
| Khi nào | **Chỉ lần boot đầu tiên**. Stop rồi start lại, hay reboot, đều không chạy lại (mục 5.5 chứng minh) |
| Dòng đầu | `#!/bin/bash` để chạy như script shell. cloud-init còn hiểu định dạng YAML `#cloud-config` |
| Giới hạn | 16 KB trước khi mã hoá base64 |
| Log | `/var/log/cloud-init-output.log` trong máy |
| Bảo mật | **Ai đọc được metadata hoặc có quyền `ec2:DescribeInstanceAttribute` là đọc được user data.** Không bao giờ đặt mật khẩu, key vào đây. Dùng Parameter Store hoặc Secrets Manager (Bài 34) |

Đoạn script trên tự gọi metadata bằng V2 (mục 5.4 giải thích từng dòng). Trang chủ nginx sẽ in ra máy nào đang trả lời, rất tiện khi có nhiều máy sau load balancer (Bài 16).

##### 4.7. Kiểm tra lại và Launch

![Khung Summary: Number of instances 1; Software Image Amazon Linux 2023 AMI ami-0ab7d9cfc30047a18; Virtual server type t4g.micro; Firewall todo-ec2-sg; Storage 1 volume 8 GiB; nút Cancel, Launch instance, Preview code]({{ site.baseurl }}/assets/images/post_235/console-11-summary.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab |
|---|---|---|
| **Number of instances** | Tạo nhiều máy giống hệt nhau cùng lúc | 1 |
| **Preview code** | Hiện lệnh CLI hoặc template tương ứng với form | Mở xem để so với mục 5.3 |

Bấm **Launch instance**:

![Thông báo Success: Successfully initiated launch of instance (i-0c793f7c38e78cbb9)]({{ site.baseurl }}/assets/images/post_235/console-12-launch-success.jpg)

##### 4.8. Trang chi tiết của máy

Bấm vào ID máy:

![Instance summary của i-0c793f7c38e78cbb9 (todo-ec2-console): Public IPv4 address (che), Private IPv4 10.0.0.72, Instance state Running, Public DNS (che), Hostname type IP name ip-10-0-0-72, Instance type t4g.micro, Elastic IP addresses trống, Auto-assigned IP address (che), VPC todo-vpc, IAM role trống; các nút Connect, Instance state, Actions]({{ site.baseurl }}/assets/images/post_235/console-13-instance-summary.jpg)

| Ô | Ý nghĩa |
|---|---|
| **Public IPv4 address** | IP public hiện tại. Mất khi stop máy |
| **Private IPv4 addresses** | IP trong subnet. Giữ nguyên tới khi terminate máy |
| **Public DNS** | Tên DNS tương ứng với IP public, dạng `ec2-<ip>.ap-southeast-1.compute.amazonaws.com` |
| **Auto-assigned IP address** | Ghi rõ IP public là loại tự cấp (sẽ mất khi stop máy), khác với **Elastic IP** (giữ lại) |
| **IAM role** | Trống vì chưa gắn instance profile |

Menu **Instance state** gom các hành động ở mục 3:

![Menu Instance state: Stop instance, Start instance (mờ), Reboot instance, Hibernate instance (mờ vì chưa bật lúc tạo), Terminate (delete) instance]({{ site.baseurl }}/assets/images/post_235/console-14-instance-state.jpg)

*Hibernate instance* bị mờ vì máy không bật hibernate lúc tạo. Không bật thêm sau được.

Tab **Status and alarms**, sau khoảng 2–3 phút:

![Tab Status and alarms: Status checks, System status Check passed, Instance status Check passed, Application status None associated]({{ site.baseurl }}/assets/images/post_235/console-15-status-checks.jpg)

| Kiểm tra | AWS kiểm tra gì | Lỗi thì làm gì |
|---|---|---|
| **System status** | Phần **của AWS**: máy chủ vật lý, mạng, nguồn điện | Stop máy rồi start lại để chuyển sang host khác. Auto-recovery làm việc này tự động |
| **Instance status** | Phần **của bạn**: hệ điều hành có khởi động xong, có trả lời mạng không | Xem *Actions → Monitor and troubleshoot → Get system log*. Thường do cấu hình OS sai, ổ đầy, `fstab` lỗi |
| **Attached EBS status** | Ổ EBS gắn vào có đọc ghi được không | Xem trạng thái volume |

Mở `http://<IP public>/` trong trình duyệt từ laptop:

```
Hello from i-0c793f7c38e78cbb9 (t4g.micro) in ap-southeast-1a
```

User data đã chạy: nginx được cài, trang chủ in đúng ID máy.

#### 5. Làm bằng CLI

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
MYIP=$(curl -s https://checkip.amazonaws.com)
```

##### 5.1. Tìm AMI mới nhất, không chép tay

AWS công bố ID của AMI Amazon Linux mới nhất dưới dạng **tham số SSM công khai**. Đọc tham số là có ID đúng cho region hiện tại:

```bash
aws ssm get-parameters-by-path --path /aws/service/ami-amazon-linux-latest \
  --query "Parameters[?contains(Name,'al2023-ami-kernel-default')].[Name,Value]" --output text
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)
aws ec2 describe-images --image-ids $AMI \
  --query "Images[0].{Name:Name,Arch:Architecture,Owner:ImageOwnerAlias,Created:CreationDate,RootDevice:RootDeviceName,RootSize:BlockDeviceMappings[0].Ebs.VolumeSize,RootType:BlockDeviceMappings[0].Ebs.VolumeType,Virt:VirtualizationType,Boot:BootMode,Imds:ImdsSupport}"
```

<details markdown="1">
<summary>Output</summary>

```
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64	ami-099461df1174192cf
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64	ami-0ab7d9cfc30047a18
```

```json
{
    "Name": "al2023-ami-2023.12.20261204.0-kernel-6.18-arm64",
    "Arch": "arm64",
    "Owner": "amazon",
    "Created": "2026-12-03T23:44:00.000Z",
    "RootDevice": "/dev/xvda",
    "RootSize": 8,
    "RootType": "gp3",
    "Virt": "hvm",
    "Boot": "uefi",
    "Imds": "v2.0"
}
```
</details>

`"Imds": "v2.0"` nghĩa là AMI này tự đặt máy ở chế độ chỉ nhận IMDSv2. `"Owner": "amazon"` xác nhận AMI do AWS phát hành, không phải ai đó đặt tên giống.

##### 5.2. Key pair và Security Group

```bash
aws ec2 create-key-pair --key-name todo-key --key-type ed25519 --key-format pem \
  --tag-specifications "ResourceType=key-pair,Tags=[{Key=Project,Value=aws-lab}]" \
  --query KeyMaterial --output text > todo-key.pem
chmod 400 todo-key.pem
aws ec2 describe-key-pairs --key-names todo-key --query "KeyPairs[0].{Name:KeyName,Type:KeyType,Fingerprint:KeyFingerprint,Id:KeyPairId}"
```

```json
{
    "Name": "todo-key",
    "Type": "ed25519",
    "Fingerprint": "LM/oQ+F5uV8kuRQyMiPK7ErEFJ7CGG8JTxSIYj5hFeA=",
    "Id": "key-0cf2b02f210864ef1"
}
```

`--query KeyMaterial` lấy đúng phần private key ghi vào file. `chmod 400` là bắt buộc: `ssh` từ chối key mà người khác đọc được.

Nếu bạn đã có sẵn cặp key trên laptop, không cần AWS sinh key. Gửi public key lên là đủ, private key không bao giờ rời máy bạn:

```bash
aws ec2 import-key-pair --key-name my-laptop --public-key-material fileb://~/.ssh/id_ed25519.pub
```

Security Group mở SSH và HTTP **chỉ cho IP laptop**:

```bash
SG=$(aws ec2 create-security-group --group-name todo-ec2-sg --description "SSH and HTTP from my IP" --vpc-id $VPC \
  --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=todo-ec2-sg},{Key=Project,Value=aws-lab}]" \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SG --ip-permissions \
  "IpProtocol=tcp,FromPort=22,ToPort=22,IpRanges=[{CidrIp=$MYIP/32,Description=ssh from my laptop}]" \
  "IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=$MYIP/32,Description=http from my laptop}]" \
  --query "SecurityGroupRules[].[FromPort,CidrIpv4]" --output text
```

```
22	203.0.113.25/32
80	203.0.113.25/32
```

##### 5.3. Tạo máy

Lưu đoạn user data ở mục 4.6 thành file `userdata.sh`, rồi:

```bash
I=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.micro --key-name todo-key \
  --subnet-id $PUB_A --security-group-ids $SG \
  --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=8,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' \
  --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1,HttpEndpoint=enabled \
  --credit-specification CpuCredits=standard \
  --user-data file://userdata.sh \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-ec2-first},{Key=Project,Value=aws-lab}]" \
                       "ResourceType=volume,Tags=[{Key=Name,Value=todo-ec2-first-root},{Key=Project,Value=aws-lab}]" \
  --query "Instances[0].InstanceId" --output text)
aws ec2 wait instance-running --instance-ids $I     # 23:29:19 → 23:29:35
aws ec2 describe-instances --instance-ids $I \
  --query "Reservations[0].Instances[0].{Id:InstanceId,State:State.Name,Type:InstanceType,AZ:Placement.AvailabilityZone,PrivateIp:PrivateIpAddress,PublicIp:PublicIpAddress,Key:KeyName,Ami:ImageId,Imds:MetadataOptions.HttpTokens,Root:BlockDeviceMappings[0].Ebs.VolumeId}"
```

```json
{
    "Id": "i-07c02edaaecb526d1",
    "State": "running",
    "Type": "t4g.micro",
    "AZ": "ap-southeast-1a",
    "PrivateIp": "10.0.0.8",
    "PublicIp": "13.229.x.x",
    "Key": "todo-key",
    "Ami": "ami-0ab7d9cfc30047a18",
    "Imds": "required",
    "Root": "vol-0309efae5fae1acd9"
}
```

Từ lúc gọi lệnh tới `running` chỉ mất **16 giây**. Nhưng `running` chưa có nghĩa là app đã sẵn sàng: hệ điều hành còn đang boot và user data đang cài nginx.

| Tham số | Nghĩa là gì | Ứng với ô nào trên console |
|---|---|---|
| `--image-id` | AMI | Application and OS Images |
| `--instance-type` | Gói cấu hình | Instance type |
| `--key-name` | Key pair. Bỏ đi là máy không có key | Key pair |
| `--subnet-id` | Subnet, từ đó suy ra VPC và AZ | Network settings → Subnet |
| `--security-group-ids` | Một hoặc nhiều SG (tối đa 5) | Firewall |
| `--associate-public-ip-address` | Ép cấp hoặc không cấp IP public. Không ghi thì theo cài đặt của subnet (`todo-public-a` tự cấp) | Auto-assign public IP |
| `--block-device-mappings` | Ổ đĩa: cỡ, loại, mã hoá, xoá theo máy | Configure storage |
| `--metadata-options` | `HttpTokens=required` = chỉ IMDSv2; `HttpPutResponseHopLimit=1` vì máy không chạy container | Metadata version, hop limit |
| `--credit-specification` | `standard` hoặc `unlimited` | Credit specification |
| `--user-data` | Script. `file://` để CLI tự đọc file và mã hoá base64 | User data |
| `--iam-instance-profile Name=...` | Role cho máy | IAM instance profile (Bài 13) |
| `--disable-api-termination` | Termination protection | Termination protection |
| `--tag-specifications` | Tag cho máy, ổ, card mạng. Nhiều nhóm cách nhau bằng dấu cách | Name and tags |
| `--count` | Số máy | Number of instances |

##### 5.4. Vào máy: HTTP, SSH và metadata

Đợi khoảng 40 giây cho user data chạy xong, rồi từ laptop:

```bash
IP=$(aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
curl http://$IP/
ssh -i todo-key.pem ec2-user@$IP 'head -2 /etc/os-release; uname -m; nproc; free -m | head -2; lsblk; df -h /; systemctl is-active nginx'
```

```
Hello from i-07c02edaaecb526d1 (t4g.micro) in ap-southeast-1a
```

```
NAME="Amazon Linux"
VERSION="2023"
aarch64
2
               total        used        free      shared  buff/cache   available
Mem:             910         171         351           0         386         667
NAME          MAJ:MIN RM SIZE RO TYPE MOUNTPOINTS
nvme0n1       259:0    0   8G  0 disk 
├─nvme0n1p1   259:1    0   8G  0 part /
└─nvme0n1p128 259:2    0  10M  0 part /boot/efi
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme0n1p1  8.0G  1.9G  6.1G  24% /
active
```

Mấy điều đáng chú ý:

- `aarch64`: CPU ARM (Graviton).
- `free -m` thấy **910 MiB**, không phải 1024. Phần còn lại dành cho kernel.
- Ổ khai báo là `/dev/xvda`, nhưng trong máy hiện là **`nvme0n1`**. Trên các máy thế hệ mới, EBS được gắn qua giao tiếp NVMe. Bài 14 sẽ gặp lại chuyện đổi tên này khi gắn thêm ổ.

Giờ thử **metadata** từ trong máy (vẫn qua SSH):

```bash
# IMDSv1: GET thẳng, không token
curl -s -o /dev/null -w "%{http_code}\n" http://169.254.169.254/latest/meta-data/instance-id

# IMDSv2: xin token bằng PUT, rồi gửi token trong header
TOKEN=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
md() { curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/$1; echo; }
md meta-data/
md meta-data/instance-id
md meta-data/local-ipv4
md meta-data/public-ipv4
md meta-data/placement/availability-zone
curl -s -o /dev/null -w "%{http_code}\n" -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/iam/
md user-data | head -3
```

<details markdown="1">
<summary>Output</summary>

```
401
ami-id
ami-launch-index
ami-manifest-path
block-device-mapping/
events/
hostname
identity-credentials/
instance-action
instance-id
instance-life-cycle
instance-type
local-hostname
local-ipv4
mac
metrics/
network/
placement/
profile
public-hostname
public-ipv4
public-keys/
reservation-id
security-groups
services/
system
i-07c02edaaecb526d1
10.0.0.8
13.229.x.x
ap-southeast-1a
404
#!/bin/bash
# Chạy một lần, bằng root, ở lần khởi động đầu tiên
dnf install -y nginx
```
</details>

| Kết quả | Nghĩa là gì |
|---|---|
| `401` cho request không token | IMDSv1 đã bị tắt như ta yêu cầu (`HttpTokens=required`) |
| Danh sách `meta-data/` | Mọi thứ máy biết về chính nó. Mục `instance-life-cycle` cho biết máy là `on-demand` hay `spot` (Bài 15) |
| `404` cho `iam/` | Máy chưa có role. Khi có role, đường dẫn `iam/security-credentials/<tên-role>` trả về access key tạm thời. Đó là cách boto3 trong máy lấy quyền (Bài 6) |
| `user-data` đọc lại được | Đúng như cảnh báo ở mục 4.6: **mọi tiến trình trong máy** đều đọc được user data |

Kiểm tra user data đã chạy xong chưa:

```bash
sudo cloud-init status --long | head -4
sudo tail -n 2 /var/log/cloud-init-output.log
```

```
status: done
time: Tue, 08 Dec 2026 16:30:04 +0000
detail:
DataSourceEc2
Created symlink /etc/systemd/system/multi-user.target.wants/nginx.service → /usr/lib/systemd/system/nginx.service.
Cloud-init v. 22.2.2 finished at Tue, 08 Dec 2026 16:30:04 +0000. Datasource DataSourceEc2.  Up 40.31 seconds
```

Máy cần **40 giây** sau khi boot để chạy xong user data. Nếu `status: error`, đọc `/var/log/cloud-init-output.log` để thấy dòng script nào hỏng.

Không SSH được vào máy? Vẫn xem được màn hình console của máy từ laptop:

```bash
aws ec2 get-console-output --instance-id $I --latest --output text --query Output | grep -m2 -E 'cloud-init|Amazon Linux 2023'
```

```
[    9.098570] cloud-init[2027]: Amazon Linux 2023 repository                     85 MB/s |  93 MB     00:01
Amazon Linux 2023.12.20261204
```

##### 5.5. Vòng đời: termination protection, stop máy, đổi cấu hình, start lại

Bật termination protection rồi thử terminate máy:

```bash
aws ec2 modify-instance-attribute --instance-id $I --disable-api-termination
aws ec2 terminate-instances --instance-ids $I
```

```
An error occurred (OperationNotPermitted) when calling the TerminateInstances operation: The instance 'i-07c02edaaecb526d1' may not be terminated. Modify its 'disableApiTermination' instance attribute and try again.
```

Tắt cờ đó đi, rồi **dừng** máy (stop):

```bash
aws ec2 modify-instance-attribute --instance-id $I --no-disable-api-termination
aws ec2 stop-instances --instance-ids $I --query "StoppingInstances[0].[PreviousState.Name,CurrentState.Name]" --output text
aws ec2 wait instance-stopped --instance-ids $I            # 23:30:36 → 23:31:07
aws ec2 describe-instances --instance-ids $I \
  --query "Reservations[0].Instances[0].{State:State.Name,PrivateIp:PrivateIpAddress,PublicIp:PublicIpAddress,Reason:StateTransitionReason}"
```

```
running	stopping
```

```json
{
    "State": "stopped",
    "PrivateIp": "10.0.0.8",
    "PublicIp": null,
    "Reason": "User initiated (2026-12-08 16:30:36 GMT)"
}
```

IP private giữ nguyên, **IP public đã mất**. Đổi instance type khi máy đang ở trạng thái `stopped`, rồi start lại:

```bash
aws ec2 modify-instance-attribute --instance-id $I --instance-type t4g.small
aws ec2 start-instances --instance-ids $I --query "StartingInstances[0].[PreviousState.Name,CurrentState.Name]" --output text
aws ec2 wait instance-running --instance-ids $I
aws ec2 describe-instances --instance-ids $I \
  --query "Reservations[0].Instances[0].{State:State.Name,Type:InstanceType,PrivateIp:PrivateIpAddress,PublicIp:PublicIpAddress,Root:BlockDeviceMappings[0].Ebs.VolumeId}"
curl http://<IP mới>/
```

```
stopped	pending
```

```json
{
    "State": "running",
    "Type": "t4g.small",
    "PrivateIp": "10.0.0.8",
    "PublicIp": "47.129.x.x",
    "Root": "vol-0309efae5fae1acd9"
}
```

```
Hello from i-07c02edaaecb526d1 (t4g.micro) in ap-southeast-1a
```

Ba điều đọc được từ kết quả này:

1. **IP public đổi** từ `13.229.x.x` sang `47.129.x.x`. Ai đã trỏ DNS hoặc lưu IP cũ đều hỏng. Đó là lý do có Elastic IP (Bài 15) và load balancer (Bài 16).
2. **Ổ gốc vẫn là `vol-0309efae5fae1acd9`**: nginx và trang chủ còn nguyên. Máy mạnh gấp đôi mà không phải cài lại gì.
3. Trang chủ **vẫn ghi `t4g.micro`**, dù máy giờ là `t4g.small`. User data không chạy lại sau khi start lại máy, nên file `index.html` vẫn là bản viết lúc tạo máy. Muốn chạy việc gì **mỗi lần máy boot**, hãy dùng service systemd (Bài 13), không dùng user data.

Đổi instance type chỉ làm được khi máy **stopped**, và loại mới phải cùng kiến trúc (`t4g` ARM sang `t3` x86 sẽ không boot được với AMI ARM).

Xem status check sau khi start lại:

```bash
aws ec2 wait instance-status-ok --instance-ids $I     # 23:31:35 → 23:34:22
aws ec2 describe-instance-status --instance-ids $I \
  --query "InstanceStatuses[0].{State:InstanceState.Name,System:SystemStatus.Status,Instance:InstanceStatus.Status,EBS:AttachedEbsStatus.Status}"
```

```json
{
    "State": "running",
    "System": "ok",
    "Instance": "ok",
    "EBS": "ok"
}
```

Status check cần gần **3 phút** để chuyển từ `initializing` sang `ok`. Waiter `instance-status-ok` đợi giúp bạn.

#### 6. Làm bằng Terraform

Stack `infra/ec2-first` đọc VPC và subnet do stack `infra/network` tạo (tìm theo tag), giống cách làm ở Bài 10.

<details markdown="1">
<summary><code>data.tf</code>, <code>variables.tf</code>, <code>outputs.tf</code></summary>

`data.tf`:

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnet" "public_a" {
  vpc_id = data.aws_vpc.main.id
  tags   = { Name = "todo-public-a" }
}

# AMI Amazon Linux 2023 mới nhất cho ARM (Graviton), AWS tự cập nhật tham số này
data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}
```

`variables.tf`:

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

variable "instance_type" {
  type    = string
  default = "t4g.micro"
}
```

`outputs.tf`:

```hcl
output "instance_id" { value = aws_instance.first.id }
output "public_ip" { value = aws_instance.first.public_ip }
output "ssh_command" {
  value = "ssh -i todo-tf-key ec2-user@${aws_instance.first.public_ip}"
}
```

`versions.tf` và `providers.tf` giống các stack trước (provider `hashicorp/aws ~> 6.0`, `default_tags` gắn `Project=aws-lab`).
</details>

`main.tf`:

```hcl
# Chỉ gửi public key lên AWS. Private key nằm trên laptop, không vào state.
resource "aws_key_pair" "todo" {
  key_name   = "todo-tf-key"
  public_key = file("${path.module}/todo-tf-key.pub")
}

resource "aws_security_group" "ec2" {
  name        = "todo-ec2-tf-sg"
  description = "SSH and HTTP from my IP"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-ec2-tf-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "ssh" {
  security_group_id = aws_security_group.ec2.id
  description       = "ssh from my laptop"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = var.my_ip
}

resource "aws_vpc_security_group_ingress_rule" "http" {
  security_group_id = aws_security_group.ec2.id
  description       = "http from my laptop"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = var.my_ip
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.ec2.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_instance" "first" {
  ami                    = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type          = var.instance_type
  key_name               = aws_key_pair.todo.key_name
  subnet_id              = data.aws_subnet.public_a.id
  vpc_security_group_ids = [aws_security_group.ec2.id]
  user_data              = file("${path.module}/nginx-userdata.sh")

  root_block_device {
    volume_size           = 8
    volume_type           = "gp3"
    encrypted             = true
    delete_on_termination = true
  }

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required" # chỉ cho IMDSv2
    http_put_response_hop_limit = 1
  }

  credit_specification {
    cpu_credits = "standard"
  }

  tags        = { Name = "todo-ec2-tf" }
  volume_tags = { Name = "todo-ec2-tf-root" }
}
```

| Thuộc tính | Nghĩa là gì |
|---|---|
| `aws_key_pair.public_key` | Đọc file public key sinh bằng `ssh-keygen -t ed25519 -f todo-tf-key`. Có resource `tls_private_key` sinh key ngay trong Terraform, nhưng khi đó **private key nằm trong file state** dạng chữ thường. Tránh |
| `ami = ...insecure_value` | Giá trị tham số SSM. Dùng `.value` thì Terraform coi là bí mật và plan chỉ in `(sensitive value)`. AMI ID không phải bí mật, `insecure_value` cho plan in rõ ID |
| `root_block_device` | Ổ gốc, giống `--block-device-mappings` |
| `metadata_options` | Giống `--metadata-options` |
| `user_data` | Nội dung script. Terraform tự mã hoá base64 |
| `volume_tags` | Tag cho ổ đĩa. `default_tags` của provider gắn thêm `Project` |

Data source đọc tham số SSM mỗi lần `plan`. Khi AWS ra AMI mới, `plan` sẽ đề xuất **thay máy** (đổi AMI = máy mới). Production thường ghim AMI ID cụ thể, hoặc thêm `lifecycle { ignore_changes = [ami] }`, để không bị thay máy bất ngờ.

```bash
cd infra/ec2-first
ssh-keygen -q -t ed25519 -N '' -C todo-tf -f ./todo-tf-key
terraform init
terraform plan -var my_ip=$(curl -s https://checkip.amazonaws.com)/32 -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Output của <code>plan</code> và <code>apply</code> (rút gọn)</summary>

```
  # aws_instance.first will be created
      + ami                                  = "ami-0ab7d9cfc30047a18"
      + instance_type                        = "t4g.micro"
          + http_tokens                 = "required"
  # aws_key_pair.todo will be created
  # aws_security_group.ec2 will be created
  # aws_vpc_security_group_egress_rule.all will be created
  # aws_vpc_security_group_ingress_rule.http will be created
  # aws_vpc_security_group_ingress_rule.ssh will be created
Plan: 6 to add, 0 to change, 0 to destroy.
...
aws_key_pair.todo: Creation complete after 1s [id=todo-tf-key]
aws_security_group.ec2: Creation complete after 2s [id=sg-0877d87f51ec22aa7]
aws_instance.first: Creation complete after 14s [id=i-012e4a01ec3303e68]

Apply complete! Resources: 6 added, 0 changed, 0 destroyed.

Outputs:

instance_id = "i-012e4a01ec3303e68"
public_ip = "13.212.x.x"
ssh_command = "ssh -i todo-tf-key ec2-user@13.212.x.x"
```
</details>

```bash
curl http://$(terraform output -raw public_ip)/
ssh -i todo-tf-key ec2-user@$(terraform output -raw public_ip) 'hostname; systemctl is-active nginx'
```

```
Hello from i-012e4a01ec3303e68 (t4g.micro) in ap-southeast-1a
ip-10-0-0-190.ap-southeast-1.compute.internal
active
```

Đổi instance type bằng Terraform. Chỉ cần `plan`, chưa `apply`:

```bash
terraform plan -var my_ip=$(curl -s https://checkip.amazonaws.com)/32 -var instance_type=t4g.small
```

```
  # aws_instance.first will be updated in-place
  ~ resource "aws_instance" "first" {
      ~ instance_type                        = "t4g.micro" -> "t4g.small"
      ~ public_dns                           = "ec2-13-212-x-x.ap-southeast-1.compute.amazonaws.com" -> (known after apply)
      ~ public_ip                            = "13.212.x.x" -> (known after apply)
        # (39 unchanged attributes hidden)
        # (9 unchanged blocks hidden)
Plan: 0 to add, 1 to change, 0 to destroy.
```

Terraform biết đổi instance type là **update in-place**: provider tự stop máy, đổi, rồi start lại. Và nó biết trước **IP public sẽ đổi** (`known after apply`), khớp với thí nghiệm ở mục 5.5.

Dọn stack:

```bash
terraform destroy -var my_ip=0.0.0.0/32
```

```
Destroy complete! Resources: 6 destroyed.
```

#### 7. Kiểm tra: máy đã chạy đúng cấu hình chưa

Vẫn ba tầng như Bài 8 (mục 7). Với EC2, "chạy" có ba mức khác nhau: AWS báo `running`, hệ điều hành boot xong (status check), và app của bạn trả lời. Đừng dừng ở mức đầu.

##### 7.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Máy ở đúng chỗ | `aws ec2 describe-instances --instance-ids $I --query "Reservations[0].Instances[0].[VpcId,SubnetId,Placement.AvailabilityZone]"` | `todo-vpc`, `todo-public-a`, `ap-southeast-1a`. Thấy VPC `172.31.x.x` là máy rơi vào VPC mặc định |
| Đúng AMI, đúng loại máy | `... --query "...[ImageId,InstanceType,Architecture]"` | AMI bạn chọn, `t4g.micro`, `arm64` |
| Chỉ cho IMDSv2 | `... --query "...MetadataOptions.[HttpTokens,HttpPutResponseHopLimit]"` | `required`. `optional` nghĩa là IMDSv1 vẫn mở |
| Ổ gốc mã hoá | `aws ec2 describe-volumes --volume-ids <vol> --query "Volumes[0].[Encrypted,VolumeType,Size]"` | `True`, `gp3`, `8` |
| SG đúng | `... --query "...SecurityGroups[].GroupName"` | `todo-ec2-sg`, không phải `launch-wizard-1` |
| Có / không có role | `... --query "...IamInstanceProfile.Arn"` | `None` ở bài này. Bài 13 phải ra ARN của `todo-api-ec2` |
| Credit mode | `aws ec2 describe-instance-credit-specifications --instance-ids $I` | `standard` |
| Không có drift (Terraform) | `terraform plan -detailed-exitcode` | Mã thoát `0`, "No changes" |

Với stack Terraform ở mục 6, lần `plan` ngay sau `apply` cho kết quả:

```
Terraform has compared your real infrastructure against your configuration
and found no differences, so no changes are needed.
```

##### 7.2. Hỏi AWS

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Phần cứng và hệ điều hành ổn | `aws ec2 describe-instance-status --instance-ids $I` | `System ok`, `Instance ok`, `EBS ok` (mục 5.5). Cần 2–3 phút sau khi start máy |
| Máy có boot tới đâu | `aws ec2 get-console-output --instance-id $I --latest` | Thấy dòng cloud-init và dấu nhắc đăng nhập. Rất hữu ích khi SSH không vào được |
| Laptop tới được cổng 22, 80 | Reachability Analyzer với nguồn là Internet Gateway, đích là máy (Bài 10, mục 8.2) | `NetworkPathFound: True`. Lab này không chạy, mỗi lần ~0,10 USD |

##### 7.3. Thử thật

| Ở đâu | Lệnh | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| Laptop | `curl -m 5 http://$IP/` | `Hello from i-... ` | Timeout: SG, route, IP public. Refused: nginx chưa chạy (user data chưa xong hoặc lỗi) |
| Laptop | `ssh -i todo-key.pem ec2-user@$IP` | Vào được | `Permission denied (publickey)`: sai key hoặc sai user (`ubuntu` / `ec2-user`). `UNPROTECTED PRIVATE KEY FILE`: quên `chmod 400` |
| Trong máy | `sudo cloud-init status` | `status: done` | `running`: đợi. `error`: đọc `/var/log/cloud-init-output.log` |
| Trong máy | `systemctl is-active nginx` | `active` | `failed`: `journalctl -u nginx` |
| Trong máy | `curl -s -o /dev/null -w "%{http_code}\n" http://169.254.169.254/latest/meta-data/` | `401` | `200`: IMDSv1 còn mở |

#### Dọn tài nguyên

| Tài nguyên | Cách dọn | Tốn tiền nếu quên? |
|---|---|---|
| EC2 `todo-ec2-console`, `todo-ec2-first` | Terminate | **Có**, ~0,25 USD/ngày mỗi máy (`t4g.micro`), cộng IPv4 public ~0,12 USD/ngày |
| Ổ gốc của hai máy | Tự xoá theo máy (*Delete on termination*) | Có, nếu bạn đã đặt No |
| Stack Terraform | `terraform destroy` | |
| SG `todo-ec2-sg`, key pair `todo-key` | **Giữ** cho Bài 13–15 | Không |

```bash
aws ec2 terminate-instances --instance-ids $I $IC \
  --query "TerminatingInstances[].[InstanceId,PreviousState.Name,CurrentState.Name]" --output text
aws ec2 wait instance-terminated --instance-ids $I $IC
aws ec2 describe-volumes --filters Name=tag:Project,Values=aws-lab --query "length(Volumes)"
```

```
i-07c02edaaecb526d1	running	shutting-down
i-0c793f7c38e78cbb9	running	shutting-down
0
```

(`$IC` là ID máy tạo bằng console.) Không còn ổ đĩa nào: cả hai ổ gốc đã bị xoá cùng máy. Máy đã terminate còn hiện trong danh sách thêm khoảng một giờ với trạng thái `terminated`, không tính tiền, rồi tự biến mất.

#### Tóm tắt

- Một máy EC2 được lắp từ nhiều mảnh: **instance** (CPU, RAM), **AMI**, **ổ EBS**, **card mạng + Security Group**, **IP public**, key pair, user data, role. Mỗi mảnh có vòng đời riêng.
- Tên instance type = họ + thế hệ + thuộc tính + cỡ. Chọn thế hệ mới, ưu tiên Graviton (`g`), bắt đầu nhỏ rồi đo. Họ `t` chạy bằng CPU credit.
- **Stop máy** giữ ổ và IP private nhưng **mất IP public**, và bạn chỉ còn trả tiền ổ. **Terminate máy** thì mất hết, ổ gốc bị xoá theo. Muốn đổi instance type phải stop máy trước.
- **User data** chạy một lần bằng root ở lần boot đầu, ai trong máy cũng đọc được: không đặt bí mật vào đó.
- **IMDSv2** (`HttpTokens=required`) chặn kiểu tấn công SSRF lấy credential của role. AL2023 bật sẵn; vẫn nên ghi rõ trong code.
- Không chép tay AMI ID: đọc tham số SSM `/aws/service/ami-amazon-linux-latest/...`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Chạy script cài đặt khi máy khởi động lần đầu" | **User data** |
| "Code trong EC2 cần biết instance ID, AZ, IP của chính nó" | **Instance metadata** `169.254.169.254` |
| "Ngăn SSRF lấy credential từ metadata" | Bắt buộc **IMDSv2** (`HttpTokens=required`) |
| "Sau khi stop/start, ứng dụng bên ngoài không gọi được EC2 nữa" | IP public đã đổi: dùng **Elastic IP**, hoặc load balancer kèm DNS |
| "Khởi động lại nhanh, giữ nguyên trạng thái trong RAM" | **Hibernate** (bật lúc tạo, ổ gốc mã hoá) |
| "Ngăn ai đó vô tình terminate máy" | **Termination protection** (lưu ý: không chặn `shutdown` trong máy nếu shutdown behavior là terminate) |
| "Tải CPU thấp, thỉnh thoảng tăng đột biến, chi phí thấp" | Họ **`t`** (burstable) |
| "Máy `t` chạy chậm hẳn sau một thời gian tải cao" | Máy đã hết **CPU credit** ở chế độ standard: chuyển sang unlimited, hoặc đổi sang họ `m`/`c` |
| "Nhiều RAM cho cache trong bộ nhớ" / "nhiều CPU cho batch" | Họ **`r`** / họ **`c`** |
| "Giá tốt nhất trên mỗi đơn vị hiệu năng, ứng dụng hỗ trợ ARM" | **Graviton** |
| "System status check failed" | Lỗi phía AWS: stop rồi start lại máy (để chuyển host), hoặc dùng auto-recovery |
| "Instance status check failed" | Lỗi trong hệ điều hành của bạn: xem system log và sửa cấu hình |

#### Câu hỏi ôn tập

**Câu 1.** Một máy EC2 chạy API, client bên ngoài gọi bằng IP public. Sau đợt bảo trì, kỹ sư stop rồi start lại máy, client không gọi được nữa dù máy `running` và status check `ok`. Nguyên nhân có khả năng nhất?

- A. Security Group bị xoá khi stop máy.
- B. Máy nhận IP public mới khi start lại; client vẫn gọi IP cũ.
- C. Ổ EBS bị xoá khi stop máy.
- D. User data chạy lại và ghi đè cấu hình.

<details markdown="1">
<summary>Đáp án</summary>

**B.** IP public tự cấp không giữ được qua một lần stop rồi start lại. Cách sửa là dùng Elastic IP, hoặc tốt hơn là đặt máy sau load balancer và dùng DNS. A và C sai vì SG và ổ EBS không đổi khi stop máy. D sai vì user data chỉ chạy ở lần boot đầu tiên.
</details>

**Câu 2.** Đội bảo mật phát hiện ứng dụng web trên EC2 có lỗi SSRF. Họ lo kẻ tấn công lấy được credential của IAM role gắn vào máy. Thay đổi nào giảm rủi ro này nhanh nhất mà không cần sửa code ứng dụng?

- A. Gỡ IAM role, dùng access key ghi trong file cấu hình.
- B. Đặt `HttpTokens=required` để chỉ cho phép IMDSv2.
- C. Chuyển máy sang subnet private.
- D. Bật termination protection.

<details markdown="1">
<summary>Đáp án</summary>

**B.** IMDSv2 bắt buộc request `PUT` lấy token kèm header riêng trước, lỗi SSRF thông thường không làm được. A tệ hơn: key dài hạn nằm trong máy. C không ngăn được request từ chính máy tới metadata. D không liên quan.
</details>

**Câu 3.** Một công ty muốn mỗi máy EC2 mới tự cài agent giám sát và kéo code ứng dụng ở lần khởi động đầu tiên, không ai phải đăng nhập vào máy. Cách đơn giản nhất?

- A. Viết script vào user data.
- B. Dùng instance metadata.
- C. Bật detailed monitoring.
- D. Tạo snapshot EBS sau mỗi lần cài.

<details markdown="1">
<summary>Đáp án</summary>

**A.** User data chạy bằng root ở lần boot đầu. B chỉ để đọc thông tin, không chạy được gì. C là metric 1 phút. D không tự động cài gì cho máy mới. (Nếu muốn máy khởi động nhanh hơn, bước tiếp theo là đóng gói sẵn vào một AMI riêng, Bài 14.)
</details>

**Câu 4.** Một máy `t3.medium` chạy báo cáo mỗi đêm. Ban đầu chạy nhanh, sau khoảng một giờ thì CPU bị giới hạn khoảng 20% và báo cáo chậm hẳn. Máy đang ở chế độ credit `standard`. Hai cách khắc phục hợp lý? (Chọn hai)

- A. Bật chế độ `unlimited`.
- B. Chuyển sang họ `c` hoặc `m` cùng cỡ.
- C. Bật hibernate.
- D. Tăng dung lượng ổ EBS.
- E. Đổi sang AMI mới hơn.

<details markdown="1">
<summary>Đáp án</summary>

**A và B.** Máy đã tiêu hết CPU credit nên bị kìm về mức nền. Unlimited cho chạy tiếp và tính thêm tiền theo vCPU-giờ. Nếu tải cao kéo dài là bình thường, họ không burst như `c` hoặc `m` rẻ và ổn định hơn. C, D, E không ảnh hưởng tới CPU credit.
</details>

**Câu 5.** Một ứng dụng cần khởi động lại nhanh vào đầu giờ làm việc và giữ nguyên dữ liệu đã nạp vào RAM (mất 15 phút để nạp lại từ đầu). Ban đêm muốn tắt máy để tiết kiệm. Giải pháp?

- A. Stop máy ban đêm, start lại buổi sáng.
- B. Bật hibernate lúc tạo máy (ổ gốc mã hoá, đủ chỗ cho RAM), hibernate ban đêm.
- C. Reboot máy mỗi sáng.
- D. Terminate máy ban đêm, tạo lại từ AMI buổi sáng.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Hibernate ghi RAM xuống ổ EBS, lúc start lại thì nạp lại,
 ứng dụng chạy tiếp như chưa từng tắt. Trong lúc ngủ chỉ trả tiền ổ. A làm mất RAM, phải nạp lại 15 phút. C không tiết kiệm gì. D mất cả dữ liệu trên ổ gốc.
</details>

Máy đã chạy được nginx. Bài tiếp theo đặt **todo API thật** lên EC2: user data viết service systemd, máy có role, và bạn sẽ vào máy bằng **Session Manager** thay cho SSH, không cần mở cổng 22 hay giữ file key nào.
