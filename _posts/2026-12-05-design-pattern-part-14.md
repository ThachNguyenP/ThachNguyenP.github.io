---
layout: post
title:  "324. Design Pattern với Ruby (Bài 14: Template Method & Tổng kết)."
date:   2026-12-05 17:13:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Template Method** định nghĩa **khung** của một thuật toán trong class cha: các bước nào, theo thứ tự nào. Một vài bước được để trống cho class con điền vào. Class con không đổi được thứ tự, chỉ đổi được nội dung từng bước. Đây là pattern dựa trên **kế thừa** duy nhất trong series, và bạn đã gặp nó rất nhiều lần: mỗi lần <mark>include Comparable</mark> rồi viết <mark><=></mark>, mỗi lần viết <mark>perform</mark> cho một job.

Bài này là bài cuối, nên phần cuối có một bảng tổng kết để tra nhanh khi gặp vấn đề nên dùng pattern nào.

#### Vấn đề

Trang quản trị xuất báo cáo doanh thu ra CSV và Markdown. Hai class viết riêng:

```rb
class CsvReport
  def export(title, rows)
    lines = [rows.first.keys.join(",")]
    rows.each { |row| lines << row.values.join(",") }
    lines.join("\n")
  end
end

class MarkdownReport
  def export(title, rows)
    lines = ["### #{title}", "", "| #{rows.first.keys.join(' | ')} |", "|---|---|"]
    rows.each { |row| lines << "| #{row.values.join(' | ')} |" }
    lines << "" << "_#{rows.size} dòng_"
    lines.join("\n")
  end
end
```

Hai method <mark>export</mark> có cùng một bộ khung: viết phần đầu, viết từng dòng, viết phần cuối, ghép lại. Chỉ chi tiết từng bước là khác. Khi cần sửa khung (bỏ qua dòng rỗng, thêm định dạng HTML, giới hạn 10.000 dòng), phải sửa ở mọi class, và các class dần lệch nhau.

#### Ý tưởng

Đưa khung lên class cha, trong một method gọi là **template method**. Các bước khác nhau trở thành method riêng mà class con ghi đè. Có hai loại bước:
- **Bước trừu tượng** (abstract): class con **bắt buộc** phải viết. Trong Ruby, class cha <mark>raise NotImplementedError</mark>.
- **Hook**: class cha có sẵn cách làm mặc định (thường là không làm gì), class con **có thể** ghi đè nếu muốn.

![Sơ đồ class của Template Method]({{ site.baseurl }}/assets/images/post_324/template-method-uml.svg)

#### Cài đặt

```ruby
class ReportExporter
  # template method: khung cố định, class con không ghi đè method này
  def export(title, rows)
    rows = rows.reject { |row| row.values.all?(&:nil?) }
    lines = [header(title, rows.first.keys)]
    rows.each { |row| lines << format_row(row.values) }
    lines << footer(rows) if footer(rows)
    lines.join("\n")
  end

  private

  # các bước trừu tượng
  def header(_title, _columns) = raise(NotImplementedError, "#{self.class} phải định nghĩa header")
  def format_row(_values) = raise(NotImplementedError, "#{self.class} phải định nghĩa format_row")

  # hook: mặc định không có phần cuối
  def footer(_rows) = nil
end

class CsvExporter < ReportExporter
  private

  def header(_title, columns) = columns.join(",")
  def format_row(values) = values.join(",")
end

class MarkdownExporter < ReportExporter
  private

  def header(title, columns)
    "### #{title}\n\n| #{columns.join(' | ')} |\n|#{'---|' * columns.size}"
  end

  def format_row(values) = "| #{values.join(' | ')} |"
  def footer(rows) = "\n_#{rows.size} dòng_"
end

rows = [
  { mon: "Phở bò", so_luong: 120, doanh_thu: 6_600_000 },
  { mon: nil, so_luong: nil, doanh_thu: nil },
  { mon: "Bánh mì", so_luong: 300, doanh_thu: 7_500_000 }
]

puts CsvExporter.new.export("Doanh thu tháng 12", rows)
puts
puts MarkdownExporter.new.export("Doanh thu tháng 12", rows)
```
```
mon,so_luong,doanh_thu
Phở bò,120,6600000
Bánh mì,300,7500000

### Doanh thu tháng 12

| mon | so_luong | doanh_thu |
|---|---|---|
| Phở bò | 120 | 6600000 |
| Bánh mì | 300 | 7500000 |

_2 dòng_
```

Dòng rỗng ở giữa bị bỏ qua ở **cả hai** định dạng, vì việc lọc nằm trong khung, viết một lần. <mark>CsvExporter</mark> không cần phần cuối nên không định nghĩa <mark>footer</mark>, dùng hook mặc định.

Quên một bước trừu tượng thì lỗi báo rõ ràng ngay lần chạy đầu tiên:

```ruby
class HtmlExporter < ReportExporter
  private

  def header(title, _columns) = "<h3>#{title}</h3><table>"
  # quên format_row
end

begin
  HtmlExporter.new.export("Doanh thu", rows)
rescue NotImplementedError => e
  puts e.message
end
```
```
HtmlExporter phải định nghĩa format_row
```

Đây là lý do nên viết method trừu tượng có <mark>raise</mark> thay vì bỏ trống: lỗi nói đúng tên class và tên method cần viết, thay vì một <mark>NoMethodError</mark> khó hiểu hơn.

#### Phiên bản Ruby: template method trong module

Trong Ruby, Template Method không nhất thiết đi qua kế thừa class. Module <mark>Comparable</mark> là một template method thuần túy: nó định nghĩa sẵn <mark><</mark>, <mark><=</mark>, <mark>></mark>, <mark>>=</mark>, <mark>==</mark>, <mark>between?</mark>, <mark>clamp</mark>, tất cả dựa trên **một bước** mà bạn phải tự viết: <mark><=></mark>.

```ruby
class Version
  include Comparable

  attr_reader :parts

  def initialize(text) = @parts = text.split(".").map(&:to_i)

  # bước duy nhất phải viết; Comparable lo phần còn lại
  def <=>(other) = parts <=> other.parts

  def to_s = parts.join(".")
end

versions = %w[1.10.0 1.2.3 1.9].map { |v| Version.new(v) }

puts versions.sort.join(", ")
puts versions.max
puts Version.new("1.10") > Version.new("1.9")
puts Version.new("1.5").between?(Version.new("1.2"), Version.new("2.0"))
```
```
1.2.3, 1.9, 1.10.0
1.10.0
true
true
```

So sánh chuỗi thông thường sẽ cho <mark>"1.10" < "1.9"</mark>; ở đây so sánh theo từng phần số nên đúng. <mark>Enumerable</mark> cũng vậy: viết <mark>each</mark>, nhận về hơn 50 method (bài 5 và bài 9 đã dùng).

#### Template Method trong Rails

- **Active Job**: Rails lo khung (lấy job khỏi hàng đợi, dựng lại tham số, chạy callback, retry khi lỗi, ghi log), bạn chỉ viết bước <mark>perform</mark>.
- **Callback ActiveRecord** là các hook trong template method <mark>save</mark>: khung là "validate → before_save → INSERT/UPDATE → after_save → commit → after_commit", bạn gắn code vào từng điểm.
- **Minitest/RSpec**: khung chạy một test là <mark>setup</mark> → test → <mark>teardown</mark>; bạn ghi đè các hook.
- **Validator tự viết**: kế thừa <mark>ActiveModel::Validator</mark>, viết bước <mark>validate(record)</mark>; Rails lo phần gọi nó đúng lúc và gom lỗi.

```rb
class PhoneValidator < ActiveModel::EachValidator
  def validate_each(record, attribute, value)
    record.errors.add(attribute, "không hợp lệ") unless value.to_s.match?(/\A0\d{9}\z/)
  end
end
```

#### Template Method hay Strategy?

Cùng một vấn đề "thuật toán có phần thay đổi", hai cách giải:

| | Template Method | Strategy (bài 10) |
|---|---|---|
| Cơ chế | Kế thừa: class con ghi đè bước | Composition: truyền object vào |
| Đổi lúc chạy | Không, chọn class lúc viết code | Có |
| Đơn vị thay đổi | Từng bước nhỏ trong một khung | Cả thuật toán |
| Hợp với | Framework: "bạn viết bước này, phần còn lại tôi lo" | Ứng dụng: nhiều biến thể ghép linh hoạt |

Một dấu hiệu nên chuyển từ Template Method sang Strategy: class con bắt đầu cần **tổ hợp** các bước của nhau (CSV nhưng có phần cuối giống Markdown), hoặc cây kế thừa sâu hơn hai tầng.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Nhiều class có cùng khung xử lý, chỉ khác vài bước | Chỉ có một biến thể |
| Viết framework/thư viện cho người khác điền các bước | Các bước cần thay đổi lúc chạy hoặc tổ hợp tự do: dùng Strategy |
| Muốn bảo đảm thứ tự các bước không bị class con phá | Class con phải hiểu hết chi tiết class cha mới ghi đè đúng |

#### Tổng kết series: gặp vấn đề nào, nghĩ tới pattern nào

| Bạn đang gặp | Thử nghĩ tới | Bài |
|---|---|---|
| Cần đúng một object dùng chung cho cả ứng dụng | Singleton (hoặc module, hằng số) | 2 |
| Cùng một <mark>case</mark> chọn class để <mark>new</mark> xuất hiện ở nhiều nơi | Factory Method / Simple Factory | 3 |
| Tạo object qua nhiều bước, nhiều tùy chọn, có bước tùy điều kiện | Builder | 4 |
| Thư viện bên ngoài có API không khớp với code của bạn | Adapter | 5 |
| Muốn thêm log, cache, retry... bật tắt độc lập | Decorator | 6 |
| Controller phải điều phối quá nhiều hệ thống con | Facade (service object) | 7 |
| Object tạo tốn kém, cần kiểm quyền hoặc nằm ở xa | Proxy | 8 |
| Dữ liệu dạng cây, muốn xử lý lá và nhánh như nhau | Composite | 9 |
| Một thuật toán có nhiều biến thể, chọn lúc chạy | Strategy (lambda, block) | 10 |
| Một sự kiện cần báo cho nhiều bên không biết trước | Observer / pub-sub | 11 |
| Cần hoàn tác, xếp hàng, ghi lại hành động | Command | 12 |
| Nhiều method có <mark>case</mark> theo trạng thái, cần chặn chuyển sai | State / bảng chuyển trạng thái | 13 |
| Nhiều class cùng khung xử lý, chỉ khác vài bước | Template Method | 14 |

Mười pattern GoF còn lại không có bài riêng, nhưng bạn vẫn gặp chúng trong Ruby:
- **Iterator**: chính là <mark>each</mark> và <mark>Enumerable</mark>, có sẵn trong ngôn ngữ.
- **Chain of Responsibility**: Rack middleware có thể dừng request giữa chừng (như <mark>RequireToken</mark> ở bài 6), các strategy của Warden thử lần lượt cho tới khi một cái nhận xử lý.
- **Prototype**: <mark>dup</mark> và <mark>clone</mark>.
- **Memento**: lưu bản chụp trạng thái để khôi phục, như gem PaperTrail lưu các phiên bản của record.
- **Mediator**: một object trung gian điều phối nhiều object để chúng không gọi thẳng nhau (event bus ở bài 11 là một dạng).
- **Abstract Factory**, **Bridge**, **Flyweight** (Ruby tự dùng chung một object cho các symbol giống nhau, và cho chuỗi đã <mark>freeze</mark> khi bật <mark>frozen_string_literal</mark>), **Visitor** (Prism và RuboCop duyệt cây cú pháp bằng visitor), **Interpreter**.

Lời cuối: pattern là **từ vựng**, không phải mục tiêu. Code tốt là code dễ đọc, dễ đổi. Nếu một <mark>if</mark> giải quyết được vấn đề và sẽ không phình ra, đó là thiết kế tốt nhất. Hãy để code "đau" trước, rồi mới mở bảng trên ra tìm thuốc.
