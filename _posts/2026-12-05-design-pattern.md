---
layout: post
title:  "311. Design Pattern với Ruby (Bài 1: Design pattern là gì)."
date:   2026-12-05 17:00:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
Series này đi qua 13 design pattern hay gặp nhất trong code Ruby và Rails hằng ngày. Mỗi bài một pattern: bắt đầu từ một đoạn code có vấn đề, xem pattern giải quyết thế nào, vẽ sơ đồ class, cài đặt bằng Ruby thuần (chạy được ngay bằng <mark>ruby file.rb</mark>), rồi chỉ ra pattern đó đang nằm ở đâu trong Ruby và Rails mà bạn dùng mỗi ngày.

Lộ trình:

| Bài | Pattern | Nhóm | Một câu |
|---|---|---|---|
| 1 | Mở đầu | | Pattern là gì, nguyên tắc nền, cách đọc sơ đồ |
| 2 | Singleton | Creational | Cả chương trình chỉ có đúng một object |
| 3 | Factory Method | Creational | Để subclass (hoặc một chỗ duy nhất) quyết định tạo object nào |
| 4 | Builder | Creational | Lắp object phức tạp từng bước |
| 5 | Adapter | Structural | Bọc một API lạ cho khớp với interface mình cần |
| 6 | Decorator | Structural | Thêm hành vi bằng cách bọc nhiều lớp |
| 7 | Facade | Structural | Một cửa duy nhất cho cả hệ thống con |
| 8 | Proxy | Structural | Đứng thay object thật: lazy, kiểm quyền, cache |
| 9 | Composite | Structural | Cây phần tử: lá và nhánh dùng chung một interface |
| 10 | Strategy | Behavioral | Thay thuật toán lúc chạy |
| 11 | Observer | Behavioral | Báo cho nhiều bên khi có sự kiện |
| 12 | Command | Behavioral | Biến một hành động thành object: xếp hàng, undo |
| 13 | State | Behavioral | Object đổi hành vi theo trạng thái |
| 14 | Template Method | Behavioral | Khung thuật toán cố định, các bước để subclass điền |

Code trong series chạy trên Ruby 3.4. Các đoạn liên quan tới Rails chỉ để minh họa, không cần cài Rails để theo series.

#### Design pattern là gì

Năm 1994, bốn tác giả Erich Gamma, Richard Helm, Ralph Johnson và John Vlissides (hay được gọi chung là **Gang of Four**, viết tắt **GoF**) xuất bản cuốn *Design Patterns: Elements of Reusable Object-Oriented Software*. Cuốn sách gom 23 cách giải quyết những vấn đề thiết kế cứ lặp đi lặp lại trong code hướng đối tượng, đặt cho mỗi cách một cái tên, và mô tả khi nào nên dùng, dùng thì được gì, mất gì.

Vài điểm cần hiểu đúng ngay từ đầu:

- **Pattern không phải thư viện.** Không có gem nào tên là "Strategy" để cài. Pattern là một **hình dạng** của code: các class nào, ai giữ tham chiếu tới ai, ai gọi ai.
- **Giá trị lớn nhất là cái tên.** Khi đồng đội nói "chỗ này bọc thêm một decorator để log", cả team hiểu ngay cấu trúc mà không cần vẽ ra. Pattern là từ vựng chung.
- **Pattern có giá.** Mỗi pattern thêm class, thêm tầng gián tiếp. Dùng sai chỗ thì code khó đọc hơn chứ không dễ hơn. Mỗi bài trong series đều có mục "khi nào không nên dùng".
- **Ngôn ngữ thay đổi hình dạng pattern.** Sách GoF viết với C++ và Smalltalk. Trong Ruby, nhờ duck typing, block, module và metaprogramming, nhiều pattern gọn đi chỉ còn vài dòng, có cái đã có sẵn trong thư viện chuẩn (<mark>Singleton</mark>, <mark>SimpleDelegator</mark>, <mark>Forwardable</mark>...).

#### Ba nhóm pattern

GoF chia 23 pattern thành ba nhóm theo mục đích. Series chọn 13 pattern hay dùng nhất (màu đậm trong hình), 10 cái còn lại ít gặp hơn trong code Ruby ứng dụng web.

![Ba nhóm design pattern của GoF: Creational, Structural, Behavioral]({{ site.baseurl }}/assets/images/post_311/ban-do-pattern.svg)

- **Creational** (khởi tạo): trả lời câu hỏi *tạo object thế nào* để phần còn lại của code không phụ thuộc vào class cụ thể.
- **Structural** (cấu trúc): trả lời câu hỏi *ghép các object thế nào* để thành cấu trúc lớn hơn mà vẫn linh hoạt.
- **Behavioral** (hành vi): trả lời câu hỏi *các object nói chuyện và chia việc với nhau thế nào*.

#### Bốn nguyên tắc đứng sau mọi pattern

Học thuộc 23 pattern không quan trọng bằng hiểu mấy nguyên tắc mà chúng cùng dựa vào. Gặp vấn đề mới, nắm nguyên tắc thì tự nghĩ ra giải pháp, đôi khi trùng với một pattern có tên.

**1. Đóng gói phần hay thay đổi.** Tìm chỗ trong code sẽ thay đổi (cách tính phí ship, kênh gửi thông báo, định dạng xuất file...) rồi tách nó ra sau một interface, để phần còn lại không bị ảnh hưởng mỗi lần nó đổi.

**2. Lập trình theo interface, không theo class cụ thể.** Trong Java, "interface" là một từ khóa. Trong Ruby, interface là **tập method mà object trả lời được**. Code chỉ cần biết "object này có method <mark>deliver</mark>", không cần biết nó là <mark>EmailNotifier</mark> hay <mark>SmsNotifier</mark>. Đây chính là **duck typing**: *nếu nó kêu quạc quạc như vịt thì cứ coi nó là vịt*.

```ruby
class EmailNotifier
  def deliver(message) = puts("[email] #{message}")
end

class SmsNotifier
  def deliver(message) = puts("[sms] #{message}")
end

# Hàm này không quan tâm class, chỉ cần object có method deliver
def notify_all(notifiers, message)
  notifiers.each { |n| n.deliver(message) }
end

notify_all([EmailNotifier.new, SmsNotifier.new], "Đơn #42 đã giao")
```
```
[email] Đơn #42 đã giao
[sms] Đơn #42 đã giao
```

Không có <mark>implements</mark>, không có class cha chung, vậy mà <mark>notify_all</mark> vẫn làm việc với cả hai. Hầu hết pattern trong series đều dựa vào cơ chế này. Khi muốn nói rõ "đây là interface", series sẽ viết một module với các method <mark>raise NotImplementedError</mark>, chủ yếu để làm tài liệu.

**3. Ưu tiên composition hơn kế thừa.** Kế thừa gắn chặt class con với class cha ngay lúc viết code. Composition (object *chứa* object khác và nhờ nó làm việc) cho phép đổi đối tác lúc chạy. Một nửa số pattern trong series là các cách khác nhau để thay kế thừa bằng composition.

```ruby
# Kế thừa: muốn "vịt cao su" thì phải tạo class con, ghi đè fly
class Duck
  def fly = "vỗ cánh bay"
end

class RubberDuck < Duck
  def fly = "không bay được"
end

# Composition: hành vi bay là một object, gắn vào lúc tạo
class FlapWings
  def call = "vỗ cánh bay"
end

class NoFly
  def call = "không bay được"
end

class Bird
  def initialize(fly_behavior) = @fly_behavior = fly_behavior
  def fly = @fly_behavior.call
end

puts RubberDuck.new.fly
puts Bird.new(NoFly.new).fly
puts Bird.new(FlapWings.new).fly
```
```
không bay được
không bay được
vỗ cánh bay
```

Với kế thừa, 3 loại chim × 3 kiểu bay × 2 kiểu kêu có thể thành 18 class con. Với composition, chỉ cần 3 + 3 + 2 class nhỏ rồi ghép lại.

**4. SOLID.** Năm nguyên tắc do Robert C. Martin tổng hợp, mỗi pattern thường phục vụ một hai nguyên tắc trong số này:

| Chữ | Tên | Nói gọn |
|---|---|---|
| S | Single Responsibility | Mỗi class chỉ có một lý do để thay đổi |
| O | Open/Closed | Mở để mở rộng, đóng để sửa: thêm tính năng bằng cách viết code mới, không sửa code cũ |
| L | Liskov Substitution | Object con thay được object cha mà chương trình vẫn đúng |
| I | Interface Segregation | Nhiều interface nhỏ tốt hơn một interface to |
| D | Dependency Inversion | Phụ thuộc vào abstraction (interface), không phụ thuộc vào class cụ thể |

Ví dụ nhỏ về **Dependency Inversion** trong Ruby: thay vì để class tự <mark>new</mark> đối tác bên trong, hãy nhận đối tác qua <mark>initialize</mark> (dependency injection). Test dễ hơn hẳn vì có thể truyền object giả vào.

```ruby
class ReportMailer
  # mặc định dùng SmsNotifier, nhưng ai gọi cũng có thể truyền thứ khác
  def initialize(notifier: SmsNotifier.new) = @notifier = notifier
  def send_daily = @notifier.deliver("Báo cáo ngày đã sẵn sàng")
end

class FakeNotifier
  attr_reader :messages
  def initialize = @messages = []
  def deliver(message) = @messages << message
end

fake = FakeNotifier.new
ReportMailer.new(notifier: fake).send_daily
p fake.messages
```
```
["Báo cáo ngày đã sẵn sàng"]
```

#### Cách đọc sơ đồ class trong series

Mỗi bài có một sơ đồ class kiểu UML, giản lược cho dễ đọc. Mỗi hộp là một class (hoặc module), phần trên là tên, phần dưới là các method quan trọng. Màu của phần tên cho biết vai trò của class đó trong pattern:

![Chú thích ký hiệu trong sơ đồ class: kế thừa, interface, tham chiếu, chứa, phụ thuộc]({{ site.baseurl }}/assets/images/post_311/chu-thich-uml.svg)

- **Mũi tên tam giác rỗng, nét liền**: kế thừa (<mark>class B < A</mark>).
- **Mũi tên tam giác rỗng, nét đứt**: hiện thực một interface. Trong Ruby là duck typing hoặc <mark>include</mark> một module.
- **Mũi tên nét liền, đầu mở**: A giữ tham chiếu tới B (thường là một biến instance <mark>@b</mark>).
- **Hình thoi đặc**: A chứa B (composition), B sống chết theo A.
- **Mũi tên nét đứt, đầu mở**: A dùng tạm B (gọi tới, tạo ra), không giữ lại.
- **Ô vàng gấp góc**: ghi chú, thường là đoạn code ngắn cho biết method đó làm gì.

#### Học pattern thế nào cho có ích

1. **Bắt đầu từ vấn đề, không bắt đầu từ pattern.** Đừng đọc xong bài Strategy rồi đi tìm chỗ nhét Strategy vào. Hãy để ý khi code bắt đầu đau (một <mark>case</mark> dài cứ phải sửa mãi, một class biết quá nhiều thứ...), lúc đó mới mở pattern ra so.
2. **Nhận ra pattern trong code có sẵn.** Rails dùng pattern ở khắp nơi. Mỗi bài sẽ chỉ ra vài chỗ, đọc code thư viện bằng con mắt "đây là pattern gì" giúp nhớ lâu hơn nhiều.
3. **Viết phiên bản Ruby, không dịch Java sang Ruby.** Nhiều tutorial dịch nguyên si sơ đồ Java, ra code Ruby đầy class rỗng và interface thừa. Series này luôn chỉ ra phiên bản "Ruby" gọn hơn khi có.

Bài tiếp theo bắt đầu với pattern đơn giản nhất, cũng là pattern bị dùng sai nhiều nhất: **Singleton**.
