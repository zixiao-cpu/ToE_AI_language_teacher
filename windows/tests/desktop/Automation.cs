using System;
using System.Drawing;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace Snug.DesktopProbe;

// All Automation calls run on a worker in the MTA. Search only the explicit
// handle of our sample control or the toe-AI instance started by this process.
internal static class Automation
{
    public static bool Selected(nint control, string expected, bool masked)
    {
        var input = AutomationElement.FromHandle(control);
        if (!input.Current.HasKeyboardFocus || input.Current.IsPassword != masked) return false;
        if (masked) return true;
        if (!input.TryGetCurrentPattern(TextPattern.Pattern, out var result) || result is not TextPattern pattern)
            return false;
        var ranges = pattern.GetSelection();
        return expected.Length == 0 ? ranges.Length == 0 || ranges.Length == 1 && ranges[0].CompareEndpoints(
            TextPatternRangeEndpoint.Start, ranges[0], TextPatternRangeEndpoint.End) == 0 :
            ranges.Length == 1 && ranges[0].GetText(expected.Length + 1) == expected;
    }

    public static Rectangle Named(nint window, string name)
    {
        var match = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.NameProperty, name));
        if (match == null || match.Current.IsOffscreen) return Rectangle.Empty;
        var rect = match.Current.BoundingRectangle;
        if (rect.IsEmpty || !double.IsFinite(rect.Width) || !double.IsFinite(rect.Height)) return Rectangle.Empty;
        return Rectangle.FromLTRB((int)Math.Round(rect.Left), (int)Math.Round(rect.Top),
            (int)Math.Round(rect.Right), (int)Math.Round(rect.Bottom));
    }

    // The workbench disables this button only when it has neither text nor
    // an image. This check needs no selection, ValuePattern or TextPattern.
    public static bool EmptyWorkbench(nint window)
    {
        if (Named(window, "原文").IsEmpty || Named(window, "本次记录").IsEmpty ||
            Named(window, "设置").IsEmpty || Named(window, "清空原文").IsEmpty) return false;
        var clear = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.NameProperty, "清空原文"),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)));
        return clear != null && !clear.Current.IsOffscreen && !clear.Current.IsEnabled;
    }

    public static bool TextReceived(nint window, string expected)
    {
        var fields = AutomationElement.FromHandle(window).FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
            new PropertyCondition(AutomationElement.NameProperty, "原文")));
        foreach (AutomationElement field in fields)
        {
            if (field.Current.IsOffscreen || field.Current.IsPassword) continue;
            if (field.TryGetCurrentPattern(ValuePattern.Pattern, out var value) && value is ValuePattern input)
            {
                if (input.Current.Value == expected) return true;
                continue;
            }
            if (field.TryGetCurrentPattern(TextPattern.Pattern, out var text) && text is TextPattern area &&
                area.DocumentRange.GetText(expected.Length + 4).TrimEnd('\r', '\n') == expected) return true;
        }
        return false;
    }
}
