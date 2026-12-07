---
layout: post
title:  "261. AWS cho backend developer (Bài 6: VPC – mạng riêng cho mọi thứ)."
date:   2026-11-30 09:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 6
---
[Bài trước]({{ site.baseurl }}/aws-services-part-24/) khép lại phần khởi động: bạn có tài khoản an toàn, CLI, và hiểu IAM. Phần 1 bắt đầu đưa todo API lên AWS, và việc đầu tiên là dựng **mạng** cho nó. Gần như mọi service chạy thật (EC2, RDS, ElastiCache, ECS, Lambda khi cần vào database) đều nằm trong một **VPC**. Hiểu VPC sai là nguồn của rất nhiều sự cố "không kết nối được" và của những hoá đơn NAT Gateway bất ngờ.

> **Trong bài này**
> - Bạn sẽ làm được: dựng một VPC hai AZ với subnet public và private, Internet Gateway, route table, S3 gateway endpoint, bằng console trước rồi bằng CLI; đọc route table để biết traffic đi đâu.
> - Lab: 20 phút với console, thêm 20 phút nếu làm cả cách CLI. Chi phí: 0. VPC, subnet, route table, Internet Gateway, gateway endpoint đều miễn phí. Phần NAT Gateway chỉ đọc, không tạo.
> - Đề thi: SAA-C03 D1 (thiết kế mạng an toàn), D2 (nhiều AZ), D4 (chi phí NAT, endpoint). CLF-C02 D3.

#### Là gì và giải quyết vấn đề gì

Trên VPS, bạn nhận một máy với một địa chỉ IP công khai và đó là toàn bộ "mạng" của bạn. Khi có nhiều máy, bạn muốn database không lộ ra internet, các máy nói chuyện với nhau qua mạng nội bộ, chỉ một cửa duy nhất đi ra ngoài. <mark>VPC</mark> (Virtual Private Cloud) là **mạng riêng ảo** của bạn trên AWS: một khoảng địa chỉ IP bạn tự chọn, chia thành các mạng con, có bảng định tuyến, cổng ra internet, và lớp tường lửa. VPC thuộc về **một Region** và trải được qua mọi AZ của Region đó.

![VPC 10.0.0.0/16 với hai AZ, mỗi AZ một public subnet và một private subnet, Internet Gateway và S3 gateway endpoint]({{ site.baseurl }}/assets/images/post_261/vpc-lab.svg)

#### Khái niệm cần nhớ

- **CIDR**: dải địa chỉ của VPC, kích thước từ <mark>/16</mark> (65.536 địa chỉ) tới <mark>/28</mark> (16 địa chỉ), thường dùng dải riêng như <mark>10.0.0.0/16</mark>. Chọn kỹ ngay từ đầu vì khó đổi, và tránh trùng với mạng khác nếu sau này muốn nối với nhau.
- **Subnet**: chia nhỏ VPC, mỗi subnet nằm trong **đúng một AZ**. AWS giữ lại **5 địa chỉ** trong mỗi subnet (địa chỉ mạng, router, DNS, một địa chỉ dự phòng, broadcast), nên subnet <mark>/24</mark> chỉ còn 251 địa chỉ dùng được.
- **Route table**: quy định traffic của subnet đi đâu. Mỗi subnet gắn với đúng một route table. Route <mark>local</mark> (trong VPC) luôn có sẵn và không xoá được.
- **Public và private subnet**: không có công tắc "public" nào cả. Một subnet là **public** chính vì route table của nó có route <mark>0.0.0.0/0</mark> trỏ ra <mark>Internet Gateway</mark>. Không có route đó thì là **private**.
- **Internet Gateway (IGW)**: cổng nối VPC với Internet, miễn phí, mỗi VPC một cái. Máy trong public subnet còn cần **IP công khai** mới đi ra và được gọi vào.
- **NAT Gateway**: đặt ở public subnet, cho phép máy trong private subnet đi **ra** Internet (cập nhật hệ điều hành, gọi API bên ngoài) nhưng không cho ai từ ngoài đi vào.
- **Security Group và Network ACL**: hai lớp lọc traffic, lần lượt ở mức tài nguyên và mức subnet (bài 7).
- **VPC Endpoint**: truy cập service AWS bằng mạng nội bộ của AWS, không đi qua Internet hay NAT. Loại **gateway** (chỉ cho S3 và DynamoDB) là một route trong route table, miễn phí. Loại **interface** (PrivateLink, cho hầu hết service khác như ECR, SSM, Secrets Manager) là một network interface trong subnet, tính tiền theo giờ và theo dữ liệu.

#### Khi nào dùng, khi nào không

Bạn gần như luôn dùng VPC. Mỗi tài khoản có sẵn một **default VPC** ở mỗi Region (mọi subnet đều public) để thử nhanh, nhưng với hệ thống thật nên tự dựng VPC riêng với cấu trúc rõ ràng:

| Tầng | Đặt ở | Ví dụ |
|---|---|---|
| Tiếp nhận từ internet | Public subnet | ALB, NAT Gateway |
| Ứng dụng | Private subnet | ECS task, EC2 sau ALB |
| Dữ liệu | Private subnet, tách riêng | RDS, ElastiCache |

Trải subnet qua ít nhất **hai AZ** để chịu được sự cố một AZ; ALB và RDS Multi-AZ đều đòi subnet ở hai AZ trở lên.

#### Chi phí

Bản thân VPC, subnet, route table, Internet Gateway, Security Group, gateway endpoint đều **miễn phí**. Tiền phát sinh nằm ở các thành phần đi kèm:

- **NAT Gateway** (cả kiểu zonal lẫn regional): tính theo **giờ** cộng theo **GB dữ liệu đi qua**, thường là khoản bất ngờ nhất trên hoá đơn của người mới. Một NAT Gateway để quên cả tháng tốn nhiều hơn mọi thứ khác trong lab cộng lại. Form tạo VPC trên console đánh dấu lựa chọn này bằng <mark>($)</mark>.
- **Interface endpoint**: theo giờ và theo dữ liệu, nhân với số AZ.
- **Địa chỉ IPv4 công khai**: tính theo giờ cho mỗi địa chỉ (bài 9).
- **Dữ liệu** truyền giữa các AZ và ra Internet.

#### Lab: dựng VPC cho todo API

Ta dựng đúng sơ đồ ở trên: VPC <mark>10.0.0.0/16</mark>, hai AZ, mỗi AZ một public subnet và một private subnet, Internet Gateway, S3 gateway endpoint, **không** NAT Gateway. Có hai cách làm, ra cùng một kết quả:

- **Cách 1: Console**. Một form duy nhất tạo toàn bộ, dễ hình dung nhất. Nên làm cách này nếu mới bắt đầu.
- **Cách 2: CLI**. Từng lệnh tương ứng với từng dòng trong danh sách việc console đã làm. Làm cách này để hiểu VPC được lắp từ những mảnh nào, và để sau này viết script hay Terraform.

**Chỉ làm một cách.** Muốn thử cả hai thì làm xong cách 1, xoá VPC (phần dọn tài nguyên), rồi mới làm cách 2: hai VPC cùng tên <mark>todo-vpc</mark> sẽ làm lệnh tra ID ở bước chung trả về sai VPC.

Chuẩn bị: đăng nhập console qua AWS access portal như ở bài 3, chọn Region **Asia Pacific (Singapore) ap-southeast-1** ở góc trên bên phải.

##### Cách 1: Console

Gõ **VPC** vào ô tìm kiếm, mở **VPC dashboard**, bấm **Create VPC**.

**Bước 1: chọn "VPC and more" và đặt tên.** Chọn <mark>VPC and more</mark> để console tạo luôn subnet, route table, gateway; <mark>VPC only</mark> chỉ tạo cái vỏ VPC. Ở **Name tag auto-generation** gõ <mark>todo</mark>: mọi tài nguyên sẽ có tên bắt đầu bằng <mark>todo-</mark>. **IPv4 CIDR block** để <mark>10.0.0.0/16</mark>, IPv6 chọn **No IPv6 CIDR block**. Khung **Preview** bên phải vẽ lại sơ đồ mỗi khi bạn đổi một lựa chọn.

![Form Create VPC: chọn VPC and more, Name tag auto-generation là todo, IPv4 CIDR 10.0.0.0/16]({{ site.baseurl }}/assets/images/post_261/console-01-settings.jpg)

**Bước 2: AZ, subnet, NAT.** **Number of Availability Zones** chọn <mark>2</mark>, **Number of public subnets** <mark>2</mark>, **Number of private subnets** <mark>2</mark>. **NAT gateways** chọn <mark>None</mark>: đây là lựa chọn tốn tiền duy nhất trong form (dấu <mark>($)</mark> cạnh tiêu đề), và lab này không cần.

![Chọn 2 AZ, 2 public subnet, 2 private subnet, NAT gateways None]({{ site.baseurl }}/assets/images/post_261/console-02-subnets-nat.jpg)

Mặc định console chia mỗi subnet một khối <mark>/20</mark> (4.091 địa chỉ dùng được). Muốn giống hệt cách 2 (<mark>/24</mark>, 251 địa chỉ) thì mở **Customize subnets CIDR blocks** và sửa thành <mark>10.0.0.0/24</mark>, <mark>10.0.1.0/24</mark> cho public, <mark>10.0.10.0/24</mark>, <mark>10.0.11.0/24</mark> cho private. Để mặc định cũng được, các bài sau không phụ thuộc vào CIDR của subnet.

**Bước 3: endpoint và DNS.** **VPC endpoints** chọn <mark>S3 Gateway</mark> (miễn phí). **DNS options** tick cả **Enable DNS hostnames** và **Enable DNS resolution**: máy có IP công khai sẽ có thêm tên DNS công khai, và một số tính năng như private hosted zone (bài 12) cần hai tuỳ chọn này.

![VPC endpoints chọn S3 Gateway, bật cả hai DNS options]({{ site.baseurl }}/assets/images/post_261/console-03-endpoint-dns.jpg)

**Bước 4: tag.** Mở **Additional tags**, thêm Key <mark>Project</mark>, Value <mark>aws-lab</mark>. Tag này gắn vào VPC và mọi tài nguyên bên trong, để sau này lọc hoá đơn và tìm đồ cần dọn. Đừng thêm tag <mark>Name</mark> ở đây, Name đã được sinh ở bước 1.

![Additional tags: Project = aws-lab]({{ site.baseurl }}/assets/images/post_261/console-04-tags.jpg)

Bấm **Create VPC**. Console chạy một chuỗi việc và đánh dấu từng việc khi xong:

![Create VPC workflow: tạo VPC, bật DNS, tạo S3 endpoint, bốn subnet, Internet Gateway, route table public và private, gắn route table]({{ site.baseurl }}/assets/images/post_261/console-05-workflow.jpg)

Đọc kỹ danh sách này: mỗi dòng là một lời gọi API, và cách 2 sẽ gọi lại đúng các API đó bằng CLI. Bấm **View VPC**, mở tab **Resource map** để xem các mảnh nối với nhau thế nào:

![Resource map của todo-vpc: bốn subnet ở hai AZ, bốn route table, todo-igw và todo-vpce-s3]({{ site.baseurl }}/assets/images/post_261/console-06-resource-map.jpg)

Đọc từ trái sang phải: hai subnet public (biểu tượng xanh lá) dùng chung <mark>todo-rtb-public</mark>, route table này nối tới <mark>todo-igw</mark>. Mỗi subnet private có route table riêng theo AZ (<mark>todo-rtb-private1-ap-southeast-1a</mark>, <mark>todo-rtb-private2-ap-southeast-1b</mark>), hai route table này nối tới S3 endpoint <mark>todo-vpce-s3</mark>. Route table thứ tư không có tên là **main route table** AWS tạo cùng VPC; subnet nào không được gắn route table riêng sẽ dùng nó.

Console tạo route table private riêng cho mỗi AZ để sẵn chỗ cho mỗi AZ một NAT Gateway sau này. Nó chỉ gắn S3 endpoint vào route table private; máy ở public subnet vẫn tới S3 được, chỉ là đi qua Internet Gateway.

##### Cách 2: CLI

Mọi lệnh chạy trong terminal đã đăng nhập ở bài 3:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
mkdir -p ~/aws-lab/vpc && cd ~/aws-lab/vpc
```

Tên tài nguyên đặt giống hệt tên console sinh ra, để hai cách dùng chung được các bài sau.

**Bước 1: VPC.** Tương ứng các dòng *Create VPC*, *Enable DNS hostnames* trong danh sách việc của console:

```bash
VPC_ID=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 \
  --tag-specifications 'ResourceType=vpc,Tags=[{Key=Name,Value=todo-vpc},{Key=Project,Value=aws-lab}]' \
  --query Vpc.VpcId --output text)
aws ec2 modify-vpc-attribute --vpc-id $VPC_ID --enable-dns-hostnames
echo $VPC_ID
```

```
vpc-0abc1234def567890
```

DNS resolution đã bật sẵn khi tạo VPC, chỉ cần bật thêm DNS hostnames.

**Bước 2: bốn subnet ở hai AZ.** Một hàm shell nhỏ để khỏi lặp lệnh dài (chạy được trong cả bash và zsh):

```bash
subnet() {  # subnet <tên> <CIDR> <AZ>
  aws ec2 create-subnet --vpc-id $VPC_ID --cidr-block $2 --availability-zone $3 \
    --tag-specifications "ResourceType=subnet,Tags=[{Key=Name,Value=$1},{Key=Project,Value=aws-lab}]" \
    --query Subnet.SubnetId --output text
}
PUB_A=$(subnet todo-subnet-public1-ap-southeast-1a 10.0.0.0/24 ap-southeast-1a)
PUB_B=$(subnet todo-subnet-public2-ap-southeast-1b 10.0.1.0/24 ap-southeast-1b)
PRIV_A=$(subnet todo-subnet-private1-ap-southeast-1a 10.0.10.0/24 ap-southeast-1a)
PRIV_B=$(subnet todo-subnet-private2-ap-southeast-1b 10.0.11.0/24 ap-southeast-1b)

aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC_ID \
  --query "Subnets[].[Tags[?Key=='Name']|[0].Value,CidrBlock,AvailabilityZone,AvailableIpAddressCount]" \
  --output table
```

```
------------------------------------------------------------------------------------
|                                  DescribeSubnets                                 |
+---------------------------------------+---------------+------------------+-------+
|  todo-subnet-private2-ap-southeast-1b |  10.0.11.0/24 |  ap-southeast-1b |  251  |
|  todo-subnet-public2-ap-southeast-1b  |  10.0.1.0/24  |  ap-southeast-1b |  251  |
|  todo-subnet-private1-ap-southeast-1a |  10.0.10.0/24 |  ap-southeast-1a |  251  |
|  todo-subnet-public1-ap-southeast-1a  |  10.0.0.0/24  |  ap-southeast-1a |  251  |
+---------------------------------------+---------------+------------------+-------+
```

Thứ tự dòng có thể khác. Cột cuối là 251, không phải 256: 5 địa chỉ AWS giữ lại.

**Bước 3: Internet Gateway và route table public.** Tương ứng *Create internet gateway*, *Attach internet gateway to the VPC*, *Create public route table*, *Create route*, *Associate route table*:

```bash
IGW_ID=$(aws ec2 create-internet-gateway \
  --tag-specifications 'ResourceType=internet-gateway,Tags=[{Key=Name,Value=todo-igw},{Key=Project,Value=aws-lab}]' \
  --query InternetGateway.InternetGatewayId --output text)
aws ec2 attach-internet-gateway --internet-gateway-id $IGW_ID --vpc-id $VPC_ID

PUB_RT=$(aws ec2 create-route-table --vpc-id $VPC_ID \
  --tag-specifications 'ResourceType=route-table,Tags=[{Key=Name,Value=todo-rtb-public},{Key=Project,Value=aws-lab}]' \
  --query RouteTable.RouteTableId --output text)
aws ec2 create-route --route-table-id $PUB_RT --destination-cidr-block 0.0.0.0/0 --gateway-id $IGW_ID

for s in $PUB_A $PUB_B; do
  aws ec2 associate-route-table --route-table-id $PUB_RT --subnet-id $s --query AssociationId --output text
done
```

Hai việc vừa làm biến hai subnet thành public: gắn IGW vào VPC, và route table của chúng có <mark>0.0.0.0/0 → IGW</mark>. Lệnh <mark>create-route</mark> in ra <mark>{"Return": true}</mark>.

**Bước 4: route table private.** Console tạo mỗi AZ một route table private; ở đây dùng chung một cái cho gọn, vì khi chưa có NAT thì hai bảng có nội dung giống hệt nhau:

```bash
PRIV_RT=$(aws ec2 create-route-table --vpc-id $VPC_ID \
  --tag-specifications 'ResourceType=route-table,Tags=[{Key=Name,Value=todo-rtb-private},{Key=Project,Value=aws-lab}]' \
  --query RouteTable.RouteTableId --output text)
for s in $PRIV_A $PRIV_B; do
  aws ec2 associate-route-table --route-table-id $PRIV_RT --subnet-id $s --query AssociationId --output text
done
```

Route table này chỉ có route <mark>local</mark>: máy trong private subnet nói chuyện được với mọi máy trong VPC, nhưng không ra được Internet.

**Bước 5: S3 gateway endpoint.** Tương ứng *Create S3 endpoint*. Script backup của todo API ghi lên S3; gateway endpoint thêm một route tới S3 vào route table, để traffic S3 đi trong mạng AWS, kể cả từ private subnet không có NAT. Khác console một chút, ta gắn endpoint vào **cả hai** route table, vì máy EC2 ở bài 8 nằm trong public subnet:

```bash
S3_EP=$(aws ec2 create-vpc-endpoint --vpc-id $VPC_ID --vpc-endpoint-type Gateway \
  --service-name com.amazonaws.ap-southeast-1.s3 --route-table-ids $PUB_RT $PRIV_RT \
  --tag-specifications 'ResourceType=vpc-endpoint,Tags=[{Key=Name,Value=todo-vpce-s3},{Key=Project,Value=aws-lab}]' \
  --query VpcEndpoint.VpcEndpointId --output text)
```

**Bước 6: đọc route table.**

```bash
for rt in $PUB_RT $PRIV_RT; do
  aws ec2 describe-route-tables --route-table-ids $rt \
    --query "RouteTables[0].Routes[].[DestinationCidrBlock || DestinationPrefixListId, GatewayId, State]" \
    --output table
done
```

```
-----------------------------------------------------
|                DescribeRouteTables                |
+--------------+--------------------------+---------+
|  10.0.0.0/16 |  local                   |  active |
|  0.0.0.0/0   |  igw-0abc1234def567890   |  active |
|  pl-6fa54006 |  vpce-0abc1234def567890  |  active |
+--------------+--------------------------+---------+
-----------------------------------------------------
|                DescribeRouteTables                |
+--------------+--------------------------+---------+
|  10.0.0.0/16 |  local                   |  active |
|  pl-6fa54006 |  vpce-0abc1234def567890  |  active |
+--------------+--------------------------+---------+
```

Cách đọc: một gói tin đi tới đích nào thì chọn route **khớp cụ thể nhất** (prefix dài nhất). Tới <mark>10.0.x.x</mark>: đi nội bộ. Tới S3: khớp <mark>pl-...</mark>, danh sách dải IP của S3 do AWS quản lý (prefix list, ID khác nhau theo Region), đi qua endpoint. Mọi đích khác: public subnet đi ra IGW, private subnet không có route nên gói tin bị bỏ.

Làm theo cách 1 cũng đọc được y như vậy trên console: **Route tables** → chọn <mark>todo-rtb-public</mark> → tab **Routes**.

##### Bước chung cho cả hai cách: lưu ID và bật IP công khai

Các bài sau cần ID của VPC và subnet. Lệnh dưới tra ID theo **tên** nên chạy được dù bạn dựng bằng console hay CLI, rồi lưu vào <mark>ids.env</mark>:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
mkdir -p ~/aws-lab/vpc && cd ~/aws-lab/vpc
VPC_ID=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
sid() { aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC_ID Name=tag:Name,Values=$1 --query "Subnets[0].SubnetId" --output text; }
cat > ids.env <<EOF
VPC_ID=$VPC_ID
PUB_A=$(sid todo-subnet-public1-ap-southeast-1a)
PUB_B=$(sid todo-subnet-public2-ap-southeast-1b)
PRIV_A=$(sid todo-subnet-private1-ap-southeast-1a)
PRIV_B=$(sid todo-subnet-private2-ap-southeast-1b)
EOF
cat ids.env
```

```
VPC_ID=vpc-0abc1234def567890
PUB_A=subnet-0abc1234def5000a1
PUB_B=subnet-0abc1234def5000b1
PRIV_A=subnet-0abc1234def5000a2
PRIV_B=subnet-0abc1234def5000b2
```

Không dòng nào được là <mark>None</mark>; nếu có, kiểm tra lại Region và tên subnet. Mở terminal mới hay quay lại hôm sau, chỉ cần <mark>source ~/aws-lab/vpc/ids.env</mark> là có lại các biến.

Còn một việc: cả console lẫn các lệnh ở trên đều **chưa bật tự cấp IP công khai** cho public subnet. Thiếu nó, máy EC2 tạo trong public subnet sẽ không có IP công khai và không ra được Internet dù route table đúng (câu hỏi 5 ở cuối bài). Bật cho hai public subnet:

```bash
source ~/aws-lab/vpc/ids.env
for s in $PUB_A $PUB_B; do aws ec2 modify-subnet-attribute --subnet-id $s --map-public-ip-on-launch; done
aws ec2 describe-subnets --subnet-ids $PUB_A $PUB_B $PRIV_A \
  --query "Subnets[].[Tags[?Key=='Name']|[0].Value,MapPublicIpOnLaunch]" --output text
```

Hai public subnet hiện <mark>True</mark>, private subnet hiện <mark>False</mark>. Trên console, việc này nằm ở **Subnets** → chọn subnet → **Actions** → **Edit subnet settings** → tick **Enable auto-assign public IPv4 address**.

#### NAT Gateway: đọc hiểu, không tạo trong lab

Nếu app trong private subnet cần gọi một API bên ngoài (cổng thanh toán, gửi webhook) hay chạy <mark>apt update</mark>, nó cần NAT Gateway. Form ở bước 2 của cách 1 có ba lựa chọn:

- **None**: không tạo, như lab này.
- **Zonal**: kiểu NAT Gateway truyền thống, nằm trong **một AZ**, đặt ở public subnet, cần một Elastic IP. Production đặt **mỗi AZ một cái**, và route table private của AZ nào trỏ vào NAT của AZ đó, để một AZ chết không kéo theo đường ra Internet của AZ kia (đổi lại tiền nhân đôi). Đây là lý do console tạo route table private riêng cho mỗi AZ.
- **Regional**: kiểu mới, một NAT Gateway tự trải qua nhiều AZ trong VPC, khỏi phải tạo và nối từng cái. Vẫn tính tiền theo giờ và theo GB như zonal.

Đề thi SAA-C03 hiện vẫn hỏi theo mô hình zonal: "chịu lỗi AZ" nghĩa là mỗi AZ một NAT Gateway. Cách dựng một NAT zonal bằng CLI (chỉ để đọc; nếu chạy thử, xoá trong vòng một giờ):

```bash
# NAT Gateway zonal cần một Elastic IP và nằm ở PUBLIC subnet
EIP_ALLOC=$(aws ec2 allocate-address --domain vpc --query AllocationId --output text)
NAT_ID=$(aws ec2 create-nat-gateway --subnet-id $PUB_A --allocation-id $EIP_ALLOC \
  --query NatGateway.NatGatewayId --output text)
aws ec2 wait nat-gateway-available --nat-gateway-ids $NAT_ID
# route mặc định của PRIVATE subnet trỏ vào NAT
aws ec2 create-route --route-table-id $PRIV_RT --destination-cidr-block 0.0.0.0/0 --nat-gateway-id $NAT_ID

# dọn: xoá route, xoá NAT, chờ xoá xong rồi mới release Elastic IP
aws ec2 delete-route --route-table-id $PRIV_RT --destination-cidr-block 0.0.0.0/0
aws ec2 delete-nat-gateway --nat-gateway-id $NAT_ID
aws ec2 wait nat-gateway-deleted --nat-gateway-ids $NAT_ID
aws ec2 release-address --allocation-id $EIP_ALLOC
```

Dù kiểu nào, traffic tới S3 và DynamoDB nên đi qua gateway endpoint thay vì qua NAT, vì dữ liệu qua NAT tính tiền theo GB.

#### Dọn tài nguyên

**Làm tiếp bài 7 ngay**: giữ nguyên VPC, nó không tốn tiền. Bài 9 có phần dọn toàn bộ.

**Dừng ở đây**: AWS không cho xoá VPC khi còn subnet, gateway, endpoint bên trong, nên phải xoá theo thứ tự ngược với lúc tạo. Console làm hộ việc này.

**Console**: **Your VPCs** → chọn <mark>todo-vpc</mark> → **Actions** → **Delete VPC**. Hộp thoại liệt kê mọi thứ sẽ bị xoá cùng (subnet, route table, Internet Gateway, endpoint, Security Group). Gõ <mark>delete</mark> để xác nhận.

![Hộp thoại Delete VPC liệt kê các tài nguyên sẽ bị xoá cùng, ô xác nhận gõ delete]({{ site.baseurl }}/assets/images/post_261/console-07-delete.jpg)

**CLI**: tra mọi thứ theo <mark>VPC_ID</mark> nên dùng được cho cả VPC dựng bằng console:

```bash
source ~/aws-lab/vpc/ids.env
for ep in $(aws ec2 describe-vpc-endpoints --filters Name=vpc-id,Values=$VPC_ID --query "VpcEndpoints[].VpcEndpointId" --output text); do
  aws ec2 delete-vpc-endpoints --vpc-endpoint-ids $ep --query "Unsuccessful" --output text
done
for s in $(aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC_ID --query "Subnets[].SubnetId" --output text); do
  aws ec2 delete-subnet --subnet-id $s
done
for rt in $(aws ec2 describe-route-tables --filters Name=vpc-id,Values=$VPC_ID --query "RouteTables[?Associations[0].Main!=\`true\`].RouteTableId" --output text); do
  aws ec2 delete-route-table --route-table-id $rt
done
for igw in $(aws ec2 describe-internet-gateways --filters Name=attachment.vpc-id,Values=$VPC_ID --query "InternetGateways[].InternetGatewayId" --output text); do
  aws ec2 detach-internet-gateway --internet-gateway-id $igw --vpc-id $VPC_ID
  aws ec2 delete-internet-gateway --internet-gateway-id $igw
done
aws ec2 delete-vpc --vpc-id $VPC_ID
aws ec2 describe-vpcs --filters Name=tag:Project,Values=aws-lab --query "Vpcs[].VpcId" --output text
```

Lệnh cuối không in gì là đã sạch. Xoá subnet thì liên kết với route table tự mất, nên sau đó mới xoá được route table. Main route table bị bỏ qua vì nó đi cùng VPC và mất khi xoá VPC.

#### Lưu ý khi làm thật

- Đặt database và cache ở **private subnet**, đừng gắn IP công khai.
- NAT Gateway đắt; dùng **gateway endpoint** cho S3 và DynamoDB để giảm lưu lượng qua NAT, và cân nhắc interface endpoint cho ECR, CloudWatch Logs khi lưu lượng lớn.
- Chọn CIDR đủ rộng, không trùng dải mạng công ty hay VPC khác, nếu không sau này khó <mark>peering</mark> hay nối VPN.
- Subnet thuộc một AZ nên đừng đặt mọi thứ vào một subnet.
- Khi tài nguyên không ra được Internet, kiểm tra theo thứ tự: route table, IGW hoặc NAT, IP công khai, Security Group, Network ACL.
- Bật **VPC Flow Logs** khi cần điều tra traffic bị chặn (log ghi ACCEPT hay REJECT cho từng luồng).
- Khi một máy trong private subnet cần được quản trị, dùng **Session Manager** (bài 8) thay vì dựng bastion host với cổng SSH mở.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Máy trong private subnet cần tải bản vá từ Internet, không cho ai từ ngoài vào | NAT Gateway ở public subnet, route 0.0.0.0/0 của private subnet trỏ vào NAT |
| NAT Gateway chịu lỗi theo AZ | Mỗi AZ một NAT Gateway, route table riêng cho mỗi AZ |
| Truy cập S3 hoặc DynamoDB từ private subnet, không qua Internet, rẻ nhất | Gateway endpoint |
| Truy cập service khác (SQS, ECR, Secrets Manager...) riêng tư | Interface endpoint (PrivateLink) |
| Nối hai VPC | VPC peering (không bắc cầu: A–B và B–C không có nghĩa A–C) |
| Nối nhiều VPC và mạng on-premises theo kiểu trung tâm | Transit Gateway |
| Nối data center với VPC: nhanh, rẻ, qua Internet có mã hoá | Site-to-Site VPN |
| Nối data center với AWS: đường riêng, băng thông ổn định | Direct Connect (mất nhiều tuần để có) |
| Điều tra traffic bị từ chối | VPC Flow Logs |
| Subnet /24 có bao nhiêu IP dùng được | 251 (AWS giữ 5) |

#### Câu hỏi ôn tập

**1.** Ứng dụng chạy trên EC2 trong private subnet cần gọi API của một nhà cung cấp thanh toán trên Internet. Không được để EC2 nhận kết nối từ Internet. Cấu hình nào đúng?

- A. Gắn Elastic IP cho EC2
- B. Tạo NAT Gateway trong public subnet, thêm route 0.0.0.0/0 của private subnet tới NAT Gateway
- C. Thêm route 0.0.0.0/0 của private subnet tới Internet Gateway
- D. Tạo gateway endpoint

<details markdown="1">
<summary>Đáp án</summary>

**B.** NAT chỉ cho kết nối đi ra. A và C biến máy thành truy cập được từ Internet (C còn không chạy nếu máy không có IP công khai). Gateway endpoint (D) chỉ dành cho S3 và DynamoDB.
</details>

**2.** Một công ty thấy chi phí NAT Gateway rất cao. Phân tích cho thấy phần lớn lưu lượng là ứng dụng trong private subnet đọc ghi S3. Cách giảm chi phí hiệu quả nhất?

- A. Chuyển ứng dụng sang public subnet
- B. Thêm S3 gateway endpoint và gắn vào route table của private subnet
- C. Thêm NAT Gateway thứ hai
- D. Dùng NAT instance

<details markdown="1">
<summary>Đáp án</summary>

**B.** Gateway endpoint miễn phí và traffic S3 không còn qua NAT. A làm giảm bảo mật, C tăng chi phí, D giảm phí giờ nhưng thêm công vận hành và vẫn tính băng thông.
</details>

**3.** Kiến trúc có NAT Gateway duy nhất ở AZ a, ứng dụng chạy ở cả AZ a và b. Khi AZ a gặp sự cố, chuyện gì xảy ra với ứng dụng ở AZ b?

- A. Không ảnh hưởng gì
- B. Ứng dụng ở AZ b mất đường ra Internet
- C. AWS tự tạo NAT Gateway mới ở AZ b
- D. Traffic tự chuyển sang Internet Gateway

<details markdown="1">
<summary>Đáp án</summary>

**B.** NAT Gateway kiểu zonal là tài nguyên theo AZ. Để chịu lỗi, đặt một NAT Gateway mỗi AZ và cho mỗi private subnet dùng NAT trong AZ của mình. Kiểu regional mới tự trải qua nhiều AZ, nhưng khi đề nói rõ "NAT Gateway ở AZ a" thì đó là kiểu zonal.
</details>

**4.** VPC A peering với VPC B, VPC B peering với VPC C. Máy trong A có gọi được máy trong C không?

- A. Có, peering tự bắc cầu
- B. Không, peering không bắc cầu; cần peering A–C hoặc dùng Transit Gateway
- C. Có, nếu cùng Region
- D. Có, nếu cùng tài khoản

<details markdown="1">
<summary>Đáp án</summary>

**B.** Peering là quan hệ một-một, không transitive. Nhiều VPC cần nói chuyện với nhau thì Transit Gateway gọn hơn nhiều so với lưới peering.
</details>

**5.** Một subnet có route table chứa route 0.0.0.0/0 tới Internet Gateway. EC2 trong subnet đó không có IP công khai. EC2 có truy cập Internet được không?

- A. Có, vì subnet là public
- B. Không, máy cần IP công khai (hoặc Elastic IP) để giao tiếp qua Internet Gateway
- C. Có, qua NAT tự động
- D. Có, nếu Security Group mở outbound

<details markdown="1">
<summary>Đáp án</summary>

**B.** Internet Gateway dịch giữa IP riêng và IP công khai của máy; không có IP công khai thì không có gì để dịch. Đây là lỗi hay gặp khi tắt tự cấp IP công khai của subnet.
</details>

#### Tóm tắt

- <mark>VPC</mark> là mạng riêng ảo trong một Region: CIDR, subnet (mỗi cái một AZ), route table, gateway.
- Public subnet là subnet có route ra Internet Gateway; private subnet thì không. Ứng dụng và dữ liệu ở private subnet, trải qua ít nhất hai AZ.
- VPC và các thành phần cơ bản miễn phí; NAT Gateway, interface endpoint, IPv4 công khai thì tính tiền. Dùng gateway endpoint cho S3 và DynamoDB.
- Bài tiếp theo: Security Group và Network ACL, hai lớp tường lửa của VPC vừa dựng.
