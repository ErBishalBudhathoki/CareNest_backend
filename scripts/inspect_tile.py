import sys, time
sys.path.insert(0, 'scripts')
import capture_admin_flow as c

TITLE = {"invoice-list":"Invoice List","payslips":"Payslips","sil-management":"SIL Management","realtime-portal":"Real-Time Portal","requests-dashboard":"Requests","view-assignments":"View Assignments","client-feedback":"Client Feedback","pricing-management":"Pricing Management","advanced-payroll":"Advanced Payroll","training-management":"Training Management","organisation-details":"Organisation Details","email-settings":"Email Settings","smart-scheduling":"Smart Scheduling","service-expectations":"Service Expectations","employee-availability":"Employee Availability","superannuation-admin":"Superannuation","schedule":"Schedule","expenses":"Expense Management","team-dashboard":"Team Dashboard","client-list":"Client List","assign-clients":"Assign Clients"}

for tid in sys.argv[1:]:
    title = TITLE[tid]
    if not c.on_command_desk():
        c.go_to_command_desk()
    c.clear_search()
    if not c.search_and_open(title):
        print(f"!! {tid}: not found"); continue
    time.sleep(3)
    nodes = c.dump()
    print(f"=== {tid} ({title})")
    seen = set()
    for n in nodes:
        l = n['label'].replace('\n', ' / ')[:80]
        if not l or l in seen: continue
        seen.add(l)
        if l in ('Back','Search','IconData(U+0E15E)','IconData(U+0E15F)'): continue
        print('   ', repr(l), n['class'].split('.')[-1], n['cx'], n['cy'])
    c.back(); time.sleep(1.2)
    for _ in range(3):
        if c.on_command_desk(): break
        c.back(); time.sleep(1.0)
