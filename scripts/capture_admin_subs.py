import sys, time
sys.path.insert(0, 'scripts')
import capture_admin_flow as c

def open_tile(title):
    if not c.on_command_desk():
        c.go_to_command_desk()
    c.clear_search()
    ok = c.search_and_open(title)
    if not ok:
        raise RuntimeError(f'cannot open tile {title}')
    time.sleep(3.0)

def find_label(substr, startswith=False, contains=True):
    nodes = c.dump()
    for n in nodes:
        l = n['label'].replace('\n', ' / ')
        if startswith and l.lower().startswith(substr.lower()):
            return n
        if contains and not startswith and substr.lower() in l.lower():
            return n
    return None

def tap_label(substr, startswith=False):
    n = find_label(substr, startswith=startswith)
    if not n:
        raise RuntimeError(f'label not found: {substr}')
    c.tap(n['cx'], n['cy'])
    time.sleep(2.5)

def scroll_find(substr, max_swipes=14):
    for i in range(max_swipes):
        n = find_label(substr)
        if n:
            return n
        c.swipe_up(700)
        time.sleep(0.9)
    return None

def tap_scrolled(substr):
    # Reset to the top first so an earlier scroll position cannot hide the item.
    for _ in range(4):
        c.adb("shell", "input", "swipe", "540", "700", "540", "2000", "300")
        time.sleep(0.35)
    time.sleep(2.0)
    n = scroll_find(substr)
    if not n:
        raise RuntimeError(f'label not found after scroll: {substr}')
    c.tap(n['cx'], n['cy'])
    time.sleep(3.0)

def shot(name):
    c.screenshot(name)
    print('  shot', name, flush=True)

def leave_to_desk():
    for _ in range(6):
        nodes = c.dump()
        if c.screen_on_command_desk(nodes):
            return
        back_btn = c.find(nodes, lambda l: l.strip().lower() == 'back')
        if back_btn:
            c.tap(back_btn['cx'], back_btn['cy'])
        else:
            c.back()
        time.sleep(1.2)

def step(name, fn):
    try:
        fn()
    except Exception as e:
        print(f'!! {name}: {e}', flush=True)
        leave_to_desk()

def sub_invoice_detail():
    open_tile('Invoice List'); tap_label('INVVPM6210FL', startswith=True); shot('invoice-detail')

def sub_sil_rosters():
    open_tile('SIL Management'); tap_label('Rosters / Tab 3'); shot('sil-rosters')

def sub_sil_agreements():
    open_tile('SIL Management'); tap_label('Agreements / Tab 5'); shot('sil-agreements')

def sub_realtime():
    open_tile('Real-Time Portal')
    for key, label, name in [
        ('live', 'Live Insights', 'realtime-live-insights'),
        ('timeline', 'Appointment Timeline', 'realtime-appointment-timeline'),
        ('messaging', 'Secure Messaging', 'realtime-messaging-audit'),
        ('confirmation', 'Service Confirmation', 'realtime-service-confirmation'),
        ('family', 'Family Access', 'realtime-family-access'),
    ]:
        try:
            tap_scrolled(label); shot(name)
            back_btn = find_label('Back', startswith=False)
            # return to portal
            for _ in range(3):
                nodes = c.dump()
                b = c.find(nodes, lambda l: l.strip().lower() == 'back')
                if b and find_label('REALTIME PORTAL'):
                    break
                if b:
                    c.tap(b['cx'], b['cy'])
                    time.sleep(1.5)
                if find_label('REALTIME PORTAL'):
                    break
        except Exception as e:
            print(f'  !! realtime {key}: {e}', flush=True)
            leave_to_desk(); open_tile('Real-Time Portal')

def sub_smart_draft():
    open_tile('Smart Scheduling'); tap_label('2026-12-21 → 2027-01-03', startswith=True); shot('smart-scheduling-draft')

def sub_expectations():
    open_tile('Service Expectations'); tap_label('Nia Ndia / billing.ndia', startswith=True); shot('service-expectations-client')
    tap_label('ADD SERVICE EXPECTATION'); time.sleep(1.0); shot('service-expectations-editor')

def sub_availability():
    open_tile('Employee Availability'); tap_label('Roi Raker / roiraket', startswith=True); shot('employee-availability-editor')

def sub_super():
    open_tile('Superannuation'); tap_label('R / Roi Raker', startswith=True); shot('superannuation-editor')

def sub_schedule():
    open_tile('Schedule'); tap_label('IconData(U+0E15F)'); time.sleep(1.5); shot('schedule-next-week')

def sub_assignments():
    open_tile('View Assignments'); tap_label('Show Details'); shot('view-assignments-details')

def sub_org_edit():
    open_tile('Organisation Details'); tap_label('Edit Organization'); time.sleep(1.5); shot('organisation-details-edit')

def sub_email_update():
    open_tile('Email Settings'); tap_label('UPDATE EMAIL DETAILS'); time.sleep(1.5); shot('email-settings-update')

def sub_requests():
    open_tile('Requests'); tap_label('APPROVED / Tab 2'); shot('requests-approved')

def sub_pricing():
    open_tile('Pricing Management'); tap_label('OVERVIEW / HEALTHY', startswith=True); shot('pricing-overview')

def sub_advanced_payroll():
    open_tile('Advanced Payroll'); tap_label('EMPLOYEE: Onboard Tester'); shot('advanced-payroll-employee')

STEPS = [
    ('invoice-detail', sub_invoice_detail),
    ('sil-rosters', sub_sil_rosters),
    ('sil-agreements', sub_sil_agreements),
    ('realtime', sub_realtime),
    ('smart-scheduling-draft', sub_smart_draft),
    ('service-expectations', sub_expectations),
    ('employee-availability', sub_availability),
    ('superannuation', sub_super),
    ('schedule-next-week', sub_schedule),
    ('view-assignments', sub_assignments),
    ('organisation-details-edit', sub_org_edit),
    ('email-settings-update', sub_email_update),
    ('requests-approved', sub_requests),
    ('pricing-overview', sub_pricing),
    ('advanced-payroll', sub_advanced_payroll),
]

if __name__ == '__main__':
    only = set(sys.argv[1:])
    for name, fn in STEPS:
        if only and name not in only:
            continue
        print('==', name, flush=True)
        step(name, fn)
        leave_to_desk()
    print('done')
